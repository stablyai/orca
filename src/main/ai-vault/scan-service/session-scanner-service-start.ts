import type { ChildProcess } from 'node:child_process'
import { recordRelayedSpan } from '../../observability/tracer'
import type { AiVaultServiceClientOptions } from './session-scanner-service-client-state'
import { trackAiVaultServiceStderr } from './session-scanner-service-exit'
import {
  AI_VAULT_SERVICE_PROTOCOL_VERSION,
  isAiVaultServiceChildMessage,
  type AiVaultServiceInit
} from './session-scanner-service-protocol'

export async function startAiVaultServiceChild(
  options: AiVaultServiceClientOptions,
  afterOutOfMemory: boolean,
  handlers: {
    current: () => boolean
    onSpawn: (child: ChildProcess) => void
    onMessage: (message: unknown) => void
    onFault: (error: Error) => void
  }
): Promise<void> {
  try {
    const spawn = await options.prepareProcess()
    if (!handlers.current()) {
      return
    }
    const child = spawn({ afterOutOfMemory })
    handlers.onSpawn(child)
    child.on('message', (message: unknown) => {
      if (isAiVaultServiceChildMessage(message) && message.type === 'trace') {
        recordRelayedSpan(message.record)
      } else {
        handlers.onMessage(message)
      }
    })
    child.on('error', handlers.onFault)
    child.on('disconnect', () => handlers.onFault(new Error('AI Vault service disconnected.')))
    child.on('exit', (code) => handlers.onFault(new Error(`AI Vault service exited (${code}).`)))
    // Decode across chunks so a multibyte character split between them survives into the exit trace.
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (text: string) => {
      trackAiVaultServiceStderr(child, text)
      options.onStderr?.(text)
    })
    child.send({
      type: 'init',
      protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION,
      ...options.init()
    } satisfies AiVaultServiceInit)
  } catch (error) {
    if (handlers.current()) {
      handlers.onFault(error instanceof Error ? error : new Error(String(error)))
    }
  }
}
