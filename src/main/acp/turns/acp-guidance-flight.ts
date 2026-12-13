import { GuideNotWritten } from '../protocol/acp-session-guidance'
import { adoptSavedAcpPromptTurn } from '../journal/acp-saved-prompt-turn'
import type { GuideReservation } from '../../../shared/agent-session/journal/agent-session-guidance'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import type { AcpTurnFlightContext } from './acp-turn-flight-context'
import type { AcpInFlightTurn } from './acp-structured-turn-settlement'

export class AcpGuidanceFlight {
  private slot?: {
    id: string
    sent: boolean
    opened: boolean
    timer?: ReturnType<typeof setTimeout>
  }
  constructor(
    private readonly ctx: AcpTurnFlightContext,
    private readonly flight: {
      active: AcpInFlightTurn | null
      tail: () => void
      cancelForSteer: () => void
    }
  ) {}
  get current() {
    return this.slot
  }
  get sentId() {
    return this.slot?.sent ? this.slot.id : undefined
  }
  reserve(
    id: string,
    text: string,
    turnId: string,
    revision: number,
    generation: string,
    ready: () => boolean
  ): GuideReservation | undefined {
    const { connection, lane, dialect } = this.ctx.deps
    const primary = this.flight.active
    const p = primary?.rpcId
    const command = dialect?.textGuidanceCommand
    const transport = connection.guidance?.()
    const valid = () =>
      ready() &&
      transport &&
      transport.attachment === connection.guidance?.()?.attachment &&
      !this.ctx.isEnded() &&
      !this.ctx.stopCancel() &&
      this.flight.active === primary &&
      lane.openTurnId === turnId
    if (
      this.slot ||
      !primary ||
      !primary.sent ||
      !p ||
      !command ||
      !transport ||
      !valid() ||
      !lane.promptTurnIdentity(primary.send.clientMessageId)
    ) {
      return
    }
    const reserved = transport.reserve()
    const slot = (this.slot = { id, sent: false, opened: false })
    const marker = {
      primaryTurnId: turnId,
      primaryClientMessageId: primary.send.clientMessageId,
      providerSessionId: lane.translator.providerSessionId,
      acquisitionGeneration: generation,
      relayId: reserved.relayId,
      primaryRpcId: p,
      guideRpcId: reserved.id,
      expectedRowRevision: revision
    }
    const release = () => {
      if (this.slot !== slot) {
        return
      }
      this.slot = undefined
      if (!this.flight.active && !this.ctx.isEnded()) {
        this.flight.tail()
      }
    }
    const send = transport.send
    return {
      marker,
      release,
      commit: () => {
        if (!valid() || this.slot !== slot) {
          this.ctx.sink.unsettled.add(id)
          release()
          this.ctx.sink.reject(
            id,
            agentSessionFailureFact('cancelled', { neverReachedAgent: true })
          )
          return
        }
        this.track(id, text, (received, rejected) =>
          send(
            { sessionId: marker.providerSessionId, p, g: reserved.id, clientMessageId: id },
            `/${command} ${text}`,
            received,
            rejected
          )
        )
      }
    }
  }

  track(
    id: string,
    text: string,
    answer: (
      received: (response: PromptResponse) => void,
      rejected: (error: unknown) => void
    ) => Promise<PromptResponse>,
    adopted = false,
    salt?: string,
    ackOnly = false
  ): void {
    this.ctx.sink.unsettled.add(id)
    const { lane, now, withdrawPromptRequests } = this.ctx.deps
    const { translator } = lane
    const slot: NonNullable<typeof this.slot> = { id, sent: true, opened: false }
    this.slot = slot
    const preview = Array.from(text.slice(0, 162))
    const open = () => {
      if (ackOnly || slot.opened || this.slot !== slot || (!adopted && this.ctx.stopCancel())) {
        return
      }
      slot.opened = true
      const prompt = translator.openPrompt(id, now(), undefined, adopted, salt)
      translator.ownership.tools.guideTurn = prompt.promptId
      lane.apply(prompt.events)
      if (adopted) {
        adoptSavedAcpPromptTurn(lane, id, now(), [undefined, true, salt])
      }
    }
    translator.beforeRequest = () => {
      if (translator.guide?.fallback) {
        open()
      }
    }
    translator.guide = {
      id,
      preview: `⏩ Steer queued for the active turn: ${preview.slice(0, 80).join('')}${
        preview.length > 80 ? '...' : ''
      }\n`,
      fallback: !this.flight.active,
      open
    }
    if (adopted) {
      open()
    }
    const complete = (result?: PromptResponse, error?: unknown) => {
      if (this.slot !== slot) {
        return
      }
      const stop = this.ctx.stopCancel()
      const cancel = this.ctx.steerCancel.cause(id, stop)
      this.clear()
      if (slot.opened) {
        lane.apply(
          result
            ? translator.promptResult(id, result, now(), cancel)
            : translator.promptFailed(
                id,
                error instanceof Error ? error : new Error('Guide failed'),
                now()
              )
        )
        withdrawPromptRequests(id)
      }
      if (result) {
        this.ctx.sink.accept(
          id,
          undefined,
          stop ?? (result.stopReason === 'cancelled' ? 'stop' : undefined)
        )
      } else if (error instanceof GuideNotWritten) {
        this.ctx.sink.reject(id, agentSessionFailureFact('cancelled', { neverReachedAgent: true }))
      } else {
        this.ctx.sink.unknown(id, 'Guidance delivery could not be confirmed')
      }
      if (this.flight.active) {
        this.cancelRemaining()
      } else if (!this.ctx.isEnded()) {
        this.flight.tail()
      }
    }
    const failed = (error: unknown) => complete(undefined, error)
    const unconfirmed = () => {
      if (this.slot === slot && slot.timer) {
        clearTimeout(slot.timer)
        slot.timer = undefined
        this.ctx.deps.settle({
          clientMessageId: id,
          state: 'unknown',
          reason: 'Guidance delivery could not be confirmed'
        })
      }
    }
    slot.timer = setTimeout(unconfirmed, 30000)
    slot.timer.unref()
    try {
      answer(complete, failed).then(complete, (error: unknown) => {
        if (error instanceof GuideNotWritten) {
          failed(error)
        } else {
          unconfirmed()
        }
      })
    } catch (error) {
      failed(error)
    }
  }

  primaryEnded(): boolean {
    if (!this.slot) {
      return false
    }
    if (this.slot.sent) {
      const translator = this.ctx.deps.lane.translator
      if (translator.guide) {
        translator.guide.fallback = true
      }
      if (!this.ctx.stopCancel() && this.ctx.holdsSteers()) {
        this.flight.cancelForSteer()
      } else {
        this.cancelRemaining()
      }
    }
    return true
  }
  private cancelRemaining() {
    if (this.ctx.stopCancel()) {
      this.ctx.deps.withdrawRequests()
      void this.ctx.deps.connection.cancel().catch(() => undefined)
    }
  }
  end(reason: string, cause?: Error) {
    const guide = this.current
    if (guide?.sent) {
      if (guide.opened) {
        this.ctx.deps.lane.apply(
          this.ctx.deps.lane.translator.promptFailed(
            guide.id,
            cause ?? new Error(reason),
            this.ctx.deps.now()
          )
        )
        this.ctx.deps.withdrawPromptRequests(guide.id)
      }
      this.ctx.sink.unknown(guide.id, reason)
    }
    this.clear()
  }
  clear() {
    if (!this.slot) {
      return
    }
    const translator = this.ctx.deps.lane.translator
    if (!this.flight.active) {
      this.ctx.steerCancel.clear(this.slot.id)
    }
    clearTimeout(this.slot.timer)
    this.slot = undefined
    translator.beforeRequest = undefined
    translator.guide = undefined
    translator.ownership.tools.guideTurn = undefined
  }
}
