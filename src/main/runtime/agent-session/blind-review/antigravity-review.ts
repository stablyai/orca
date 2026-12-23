import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { BLIND_REVIEW_BYTES } from '../../../../shared/rpc-contract/agent-blind-review-params'
import { spawnManagedProviderStream } from '../../../provider-process/managed-provider-process'
import { isProviderRecord } from '../../../provider-process/provider-json-record'
import { prepareAntigravityReview, REVIEW_AGENT, REVIEW_DIR } from './antigravity-sandbox'
import type { ReviewLaunch } from './run-native-review'

function requireFrame(ok: unknown): asserts ok {
  if (!ok) {
    throw new Error('Unexpected Antigravity review stream.')
  }
}

// The init catalogue also names tools unavailable to this custom agent. Enforce a single
// user step and a single text response. A tool step, new turn or late event invalidates it.
export class AntigravityReviewStream {
  private id?: string
  private phase: 'init' | 'input' | 'answer' | 'result' | 'done' = 'init'
  private text = ''

  constructor(private readonly model: string) {}

  // Only the initial handshake authorizes sending the packet.
  accept(frame: unknown): boolean {
    requireFrame(isProviderRecord(frame))
    if (this.phase === 'init') {
      const { init, conversation_id: id } = frame
      requireFrame(
        frame.event === 'init' &&
          typeof id === 'string' &&
          id.trim() &&
          isProviderRecord(init) &&
          init.model === this.model &&
          init.cwd === REVIEW_DIR &&
          init.agent === REVIEW_AGENT &&
          init.permission_mode === 'strict'
      )
      this.id = id
      this.phase = 'input'
      return true
    }
    if (this.phase === 'result') {
      const { result } = frame
      requireFrame(
        frame.event === 'result' &&
          isProviderRecord(result) &&
          result.conversation_id === this.id &&
          result.status === 'SUCCESS' &&
          result.num_turns === 1 &&
          result.response === this.text &&
          this.text.trim()
      )
      this.phase = 'done'
      return false
    }
    const { step_update: step } = frame
    requireFrame(
      frame.event === 'step_update' &&
        isProviderRecord(step) &&
        step.conversation_id === this.id &&
        Object.keys(step).every((key) =>
          [
            'conversation_id',
            'step_index',
            'step_type',
            'state',
            'text_delta',
            'duration_seconds',
            'usage'
          ].includes(key)
        )
    )
    if (this.phase === 'input') {
      requireFrame(
        step.step_type === 'user_input' &&
          step.step_index === 0 &&
          step.state === 'DONE' &&
          step.text_delta === undefined
      )
      this.phase = 'answer'
    } else {
      requireFrame(
        this.phase === 'answer' &&
          step.step_type === 'agent_response' &&
          step.step_index === 1 &&
          (step.state === 'ACTIVE' || step.state === 'DONE') &&
          (step.text_delta === undefined || typeof step.text_delta === 'string')
      )
      this.text += step.text_delta ?? ''
      if (step.state === 'DONE') {
        this.phase = 'result'
      }
    }
    return false
  }

  finish(): string {
    requireFrame(this.phase === 'done')
    return this.text
  }
}

export async function* antigravityFrames(output: AsyncIterable<unknown>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  const fragments: string[] = []
  for await (const chunk of output) {
    requireFrame(chunk instanceof Uint8Array)
    bytes += chunk.byteLength
    requireFrame(bytes <= 4 * BLIND_REVIEW_BYTES)
    const text = decoder.decode(chunk, { stream: true })
    let start = 0
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
      fragments.push(text.slice(start, end))
      const line = fragments.join('')
      fragments.length = 0
      start = end + 1
      const frame: unknown = JSON.parse(line)
      yield frame
    }
    if (start < text.length) {
      fragments.push(text.slice(start))
    }
  }
  requireFrame(!decoder.decode() && fragments.length === 0)
}

export async function reviewWithAntigravity(launch: ReviewLaunch): Promise<string> {
  const { signal, model, content } = launch
  const { program, login, checkAccount } = await waitForPromiseWithSignal(
    prepareAntigravityReview(launch),
    signal
  )
  signal.throwIfAborted()
  const managed = spawnManagedProviderStream(program, {
    site: 'antigravity-blind-review',
    allowHost: false,
    inheritedEnv: {},
    lifetime: 'one-shot',
    onStderrLine: () => true
  })
  const { child } = managed
  const stream = new AntigravityReviewStream(model)
  const stopped = new AbortController()
  const active = AbortSignal.any([signal, stopped.signal])
  try {
    const closed = new Promise<void>((resolve, reject) => {
      child.on('error', reject)
      child.stdin.on('error', reject)
      child.once('close', (code) => {
        if (code === 0 && !child.outcomeLost) {
          resolve()
        } else {
          reject(new Error('Antigravity review failed.'))
        }
      })
    })
    const consume = async () => {
      child.stdin.write(`${login}\n`)
      for await (const frame of antigravityFrames(child.stdout)) {
        active.throwIfAborted()
        if (stream.accept(frame)) {
          await checkAccount()
          active.throwIfAborted()
          child.stdin.end(`${JSON.stringify({ event: 'user', message: { content } })}\n`)
        }
      }
    }
    await waitForPromiseWithSignal(Promise.all([closed, consume()]), signal)
    return stream.finish()
  } finally {
    stopped.abort()
    await managed.close()
  }
}
