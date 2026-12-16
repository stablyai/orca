// Conformance driver for iMessage over real createIMessageBridge + workerCommands + chat.db fixture.
import { dirname } from 'node:path'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { createIMessageBridge, type BridgeDeps } from '../../../imessage/imessage-bridge'
import { disconnect } from '../../../imessage/imessage-state'
import { workerCommands } from '../../../imessage/imessage-worker'
import { fixture, start as FIXTURE_START } from '../../../imessage/self-chat.test-fixture'
import { DESKTOP_CAPABILITIES } from './capabilities'
import type {
  AdapterObservation,
  ConformanceDriver,
  ConformanceDriverFactory,
  NoticeKind,
  ObservedNotice,
  ScenarioSetup
} from './contract'
import { runIMessageStep, type IMessageStepContext } from './imessage-driver-steps'
import { createStubSeam } from './stub-seam'

let driverNonce = 0

function classifyIMessageNotice(text: string): NoticeKind | null {
  const lower = text.toLowerCase()
  if (lower.includes('only the owner or invited people can ask')) {
    return 'not_allowed'
  }
  if (lower.includes('is paused.')) {
    return 'bot_paused'
  }
  if (lower.includes('over the 20 mb limit')) {
    return 'oversized_file'
  }
  return null
}

export const imessageDriverFactory: ConformanceDriverFactory = {
  adapter: 'imessage',
  capabilities: DESKTOP_CAPABILITIES.imessage,
  async create(setup?: ScenarioSetup): Promise<ConformanceDriver> {
    const runId = ++driverNonce
    const { reader, writer, add, addAttachment, restart } = fixture()
    const dir = dirname(reader.path)
    disconnect(reader.state, reader.connection, reader.target)
    writer.exec("INSERT INTO handle VALUES ('member@example.test','iMessage')")

    let nowMs = FIXTURE_START
    const rawReplies: string[] = []
    const outboundFiles: { kind: 'image' | 'file' }[] = []
    const typedPromptCodes = new Map<string, string>()
    const promptOptionsById = new Map<string, readonly { id: string; label: string }[]>()
    const slowStarted = new Map<string, boolean>()
    const textsBeforeRelease = new Map<string, string[]>()
    let latestPromptId: string | null = null

    const makeCall = () =>
      workerCommands(
        reader.state,
        reader.path,
        async (_target, text) => {
          rawReplies.push(text)
          const codeMatch = /Reply 1 ([A-F0-9]{6}) for/i.exec(text)
          if (codeMatch && latestPromptId) {
            typedPromptCodes.set(latestPromptId, codeMatch[1]!)
          }
          add(text, 1, nowMs)
          add(text, 0, nowMs + 50)
        },
        () => nowMs,
        {
          send: async (_target, _filePath, name) => {
            outboundFiles.push({ kind: /\.(png|jpe?g|webp|gif)$/i.test(name) ? 'image' : 'file' })
            addAttachment(name, { fromMe: 1, at: nowMs, isSent: 1, isDelivered: 1 })
            addAttachment(name, { fromMe: 0, at: nowMs + 50, isSent: 0, isDelivered: 1 })
          },
          waitMs: 50,
          pollMs: 5
        }
      )

    let call = makeCall()
    const opened = await call({
      kind: 'open',
      setup: { ...reader.target, botId: 'bot-scout', address: 'self@example.test' }
    })
    const binding = opened.binding
    if (!binding) {
      throw new Error('Failed to open iMessage conformance binding')
    }
    const account = `imessage:${binding.generation}`
    const members = (setup?.members ?? ['member']).map((actor) => ({
      id: actor === 'member' ? 'member@example.test' : `${actor}@example.test`,
      name: actor === 'member' ? 'Daniel Cho' : actor,
      source: 'imessage' as const,
      workspaceId: binding.generation
    }))
    let bot: Bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      paused: Boolean(setup?.paused),
      members
    })
    const seamCtrl = createStubSeam('imessage', () => nowMs)

    const makeBridge = () => {
      const deps: BridgeDeps = {
        bot: () => bot,
        host: () => ({}),
        seam: seamCtrl.seam,
        journal: () => seamCtrl.journal,
        call: (cmd) => call(cmd),
        now: () => nowMs,
        wait: async (ms) => {
          nowMs += ms
        }
      }
      return createIMessageBridge(binding, deps)
    }

    let bridge = makeBridge()
    let stopped = false

    const stepCtx: IMessageStepContext = {
      runId,
      dir,
      account,
      externalId: account,
      seamCtrl,
      getBridge: () => bridge,
      typedPromptCodes,
      promptOptionsById,
      slowStarted,
      textsBeforeRelease,
      setLatestPromptId: (id) => {
        latestPromptId = id
      },
      getBot: () => bot,
      setBot: (next) => {
        bot = next
      },
      getNow: () => nowMs,
      advanceNow: (ms) => {
        nowMs += ms
      },
      isStopped: () => stopped,
      ownerPlace: (botId) =>
        botId === binding.botId
          ? {
              source: 'imessage',
              externalId: account,
              label: 'your iMessage chat',
              lastUsedAt: 0
            }
          : null,
      insertInbound(actor, text, hasAttachment) {
        nowMs += 1_000
        if (actor === 'owner') {
          const outId = add(text, 1, nowMs)
          const inId = add(text, 0, nowMs + 50)
          if (hasAttachment) {
            writer
              .prepare('UPDATE message SET cache_has_attachments=1 WHERE ROWID IN (?,?)')
              .run(outId, inId)
          }
          return
        }
        const rowId = add(text, 0, nowMs)
        const handleId = actor === 'member' ? 3 : 2
        writer
          .prepare('UPDATE message SET handle_id=?, cache_has_attachments=? WHERE ROWID=?')
          .run(handleId, hasAttachment ? 1 : 0, rowId)
      },
      pollBridge: () => bridge.poll(),
      stopBridge() {
        stopped = true
        bridge.stop()
      },
      async startBridge() {
        nowMs += 2_500
        restart()
        call = makeCall()
        await call({ kind: 'open' })
        bridge = makeBridge()
        stopped = false
        await seamCtrl.flushLocalTurnReplies()
        await bridge.poll()
      },
      async restartBridge(sendSnapshot) {
        nowMs += 2_500
        bridge.stop()
        restart()
        call = makeCall()
        await call({ kind: 'open' })
        bridge = makeBridge()
        stopped = false
        if (sendSnapshot) {
          seamCtrl.emitSnapshot()
        }
        await seamCtrl.flushLocalTurnReplies()
        await bridge.poll()
      }
    }

    return {
      adapter: 'imessage',
      capabilities: DESKTOP_CAPABILITIES.imessage,
      runStep: (step) => runIMessageStep(stepCtx, step),
      async observe(): Promise<AdapterObservation> {
        const notices: ObservedNotice[] = []
        const outboundAnswers: string[] = []
        for (const text of rawReplies) {
          if (/Reply 1 [A-F0-9]{6} for/i.test(text)) {
            continue
          }
          const noticeKind = classifyIMessageNotice(text)
          if (noticeKind) {
            notices.push({ kind: noticeKind, text })
          } else {
            if (!seamCtrl.hasAgentReply()) {
              notices.push({ kind: 'command_reply', text })
            }
            outboundAnswers.push(text)
          }
        }
        return {
          seamMessages: [...seamCtrl.messages],
          seamAnswers: [...seamCtrl.answers],
          seamCancels: [...seamCtrl.cancels],
          outboundAnswers,
          outboundFiles,
          longAnswerPayloads: [],
          notices,
          ackAddedCount: 0,
          ackRemovedCount: 0,
          status: { appeared: false, updates: [], cleared: false, orphansAfterRestart: 0 },
          promptCards: new Map(),
          typedPromptCodes,
          textsBeforeDownloadRelease: textsBeforeRelease,
          slowDownloadStarted: slowStarted,
          health: stopped ? 'off' : 'connected'
        }
      },
      async cleanup() {
        bridge.stop()
        seamCtrl.dispose()
      }
    }
  }
}
