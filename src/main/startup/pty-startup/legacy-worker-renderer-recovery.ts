import type { TerminalRestoreStep } from '#shared/backend/backend-desktop-core-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export type LegacyWorkerRendererRecoveryOptions = {
  firstWindowStartupServicesReady: Promise<void>
  managedWslCliStartupBarrierReady?: Promise<void>
  localPtyProviderStartupReady: Promise<void>
}

export async function restoreTerminalsForWindow(
  runtime: Pick<OrcaRuntimeService, 'parts'>,
  step: TerminalRestoreStep,
  startup?: LegacyWorkerRendererRecoveryOptions
): Promise<void> {
  if (step === 'prepare') {
    await runtime.parts.chats.prepareStructuredAgentSessionStartupRestoration()
    return
  }
  try {
    if (startup) {
      const providerStartupResult = startup.localPtyProviderStartupReady.then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error })
      )
      const [providerResult] = await Promise.all([
        providerStartupResult,
        startup.firstWindowStartupServicesReady,
        startup.managedWslCliStartupBarrierReady
      ])
      if (!providerResult.ok) {
        console.warn(
          '[orchestration] legacy worker provider-ready recovery failed',
          providerResult.error
        )
        return
      }
    }
    try {
      await reconcile(runtime)
    } catch (error) {
      console.warn('[orchestration] legacy worker provider-ready recovery failed', error)
    }
  } finally {
    if (step === 'afterReconnect') {
      runtime.parts.orchestration.startupWorkerAuthority.finish()
      void runtime.parts.recovery.reportWorkerStopsAcrossRestartOnce()
    }
  }
}

async function reconcile(runtime: Pick<OrcaRuntimeService, 'parts'>): Promise<void> {
  try {
    await runtime.parts.recovery.refreshRestoredOrchestrationAuthority()
    await runtime.parts.recovery.reconcileLegacyWorkerTerminals({ materializeRenderer: true })
  } finally {
    const { placeUnshownLiveTerminalsBestEffort } =
      await import('../../runtime/terminal/adoption/unshown-live-terminal-placement')
    await placeUnshownLiveTerminalsBestEffort(runtime.parts.queries)
  }
}
