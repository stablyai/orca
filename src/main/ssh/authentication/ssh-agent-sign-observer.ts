import type {
  BaseAgent,
  GetStreamCallback,
  IdentityCallback,
  ParsedKey,
  SignCallback,
  SigningRequestOptions
} from 'ssh2'
import { loadSsh2 } from './ssh2-module-load'

type AgentPublicKey = Parameters<BaseAgent['sign']>[0]
type AgentStream = Parameters<GetStreamCallback>[1]

/** Runs when a signature is requested and returns what to run once the agent answers; `withdraw` drops the request. */
export type AgentSignObserver = (withdraw: () => void) => () => void

// Define on first use: extending BaseAgent would otherwise load ssh2 at startup (#35731).
function defineSignObservingAgent() {
  /** ssh2 signs only after PK_OK; observe signatures because it drops agent partialSuccess/method-list evidence. */
  return class SignObservingAgent extends loadSsh2().BaseAgent<ParsedKey | Buffer | string> {
    private resolved: BaseAgent | null = null

    constructor(
      private readonly source: BaseAgent | string,
      private readonly onSign: AgentSignObserver
    ) {
      super()
    }

    // Resolve lazily so queue construction cannot open an agent the attempt never uses.
    private get agent(): BaseAgent {
      this.resolved ??=
        typeof this.source === 'string' ? loadSsh2().createAgent(this.source) : this.source
      return this.resolved
    }

    getIdentities(callback: IdentityCallback): void {
      this.agent.getIdentities(callback)
    }

    sign(
      pubKey: AgentPublicKey,
      data: Buffer,
      optionsOrCallback?: SigningRequestOptions | SignCallback,
      callback?: SignCallback
    ): void {
      const hasOptions = typeof optionsOrCallback !== 'function'
      const onAnswer = hasOptions ? callback : optionsOrCallback
      let stream: AgentStream
      let withdrawn = false
      const onSettled = this.onSign(() => {
        withdrawn = true
        stream?.destroy()
      })
      // ssh2's sign() keeps its agent stream to itself; supplying the stream lets withdraw() hang up.
      const signer = new (loadSsh2().OpenSSHAgent)('')
      signer.getStream = (onStream) => {
        if (!this.agent.getStream) {
          onStream(new Error('SSH agent has no stream to sign over'))
          return
        }
        this.agent.getStream((error, opened) => {
          if (withdrawn) {
            opened?.destroy()
            return
          }
          stream = opened
          onStream(error, opened)
        })
      }
      signer.sign(pubKey, data, hasOptions ? (optionsOrCallback ?? {}) : {}, (error, signature) => {
        if (withdrawn) {
          return
        }
        onSettled()
        onAnswer?.(error, signature)
      })
    }
  }
}

let SignObservingAgent: ReturnType<typeof defineSignObservingAgent> | null = null

export function observeAgentSigning(
  agent: BaseAgent | string,
  onSign: AgentSignObserver
): BaseAgent {
  SignObservingAgent ??= defineSignObservingAgent()
  return new SignObservingAgent(agent, onSign)
}
