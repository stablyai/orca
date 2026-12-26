import type { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readSystemBootId } from '../../system/system-boot'

/** Capture before desktop's dead-terminal sweep retires the rows. Never block startup on launches. */
export async function scheduleRebootRecovery(
  runtime: OrcaRuntimeService | null,
  store: Store,
  server: AgentHookServer,
  provider: { probePtyLiveness(ptyId: string): Promise<boolean | null> } | null | undefined
): Promise<void> {
  if (!runtime || !provider) {
    return
  }
  try {
    const boot = await readSystemBootId()
    if (!boot) {
      return
    }
    const turns = server.takeRebootedTurns(boot)
    if (turns.length && store.getSettings().nativeChatResumeWorkOnRestart) {
      const probe = (id: string) => provider.probePtyLiveness(id)
      void import('../../runtime/terminal/recovery/rebooted-terminal-turns')
        .then(({ recoverRebootedTerminalTurns }) =>
          recoverRebootedTerminalTurns({ runtime, store, probe }, turns)
        )
        .catch((error) => console.warn('[terminal] reboot recovery failed', error))
    }
  } catch (error) {
    console.warn('[terminal] reboot detection failed', error)
  }
}
