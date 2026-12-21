import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import { restoreOrStripOverlayEnv } from '../../../../shared/agent-launch/startup/agent-overlay-env'
import { piTitlebarExtensionService } from '../../../pi/managed-extensions/titlebar-extension-service'
import type { AgentHookWritePermission } from './assembly'
import { clearPiAgentShadowEnv, exposePiManagedExtensionEnv } from './pi-agent'
import type { BuildPtyHostEnvOptions } from './types'

export function applyPiManagedExtensionEnv(
  id: string,
  baseEnv: Record<string, string>,
  opts: Pick<BuildPtyHostEnvOptions, 'agentStatusHooksEnabled' | 'agentsOnPath' | 'isWsl'>,
  params: {
    explicitPiAgentKind: PiAgentKind | null
    piAgentKind: PiAgentKind
    shouldPrepareOmpShadow: boolean
    shouldInstallPiExtensions: boolean
    shouldInstallOmpExtensions: boolean
    shouldInstallPrimeAgentExtensions: boolean
    preexistingPiAgentDir: string | undefined
    preexistingOmpAgentDir: string | undefined
    preexistingPrimeAgentDir: string | undefined
    isAgentHookAllowed?: AgentHookWritePermission
  }
): void {
  const isAllowed = (agent: PiAgentKind): boolean => params.isAgentHookAllowed?.(agent) ?? true
  // Preserve the user's Pi config/session root; install only Orca-owned extension files.
  if (opts.agentStatusHooksEnabled) {
    clearPiAgentShadowEnv(baseEnv, 'pi')
    clearPiAgentShadowEnv(baseEnv, 'omp')
    clearPiAgentShadowEnv(baseEnv, 'prime-agent')
    // Bare shells must not create agent homes; use existing Pi/OMP directories or userData for OMP status (#10196).
    if (
      params.shouldInstallPiExtensions &&
      params.piAgentKind === 'pi' &&
      (!opts.isWsl || isAllowed('pi'))
    ) {
      const piAllowed = isAllowed('pi')
      const piEnv = piTitlebarExtensionService.buildPtyEnv(id, params.preexistingPiAgentDir, 'pi', {
        materializeDefaultHome: params.explicitPiAgentKind === 'pi',
        cliOnPath: piAllowed && opts.agentsOnPath?.has('pi') === true,
        includeStatusExtension: piAllowed
      })
      Object.assign(baseEnv, piEnv)
      exposePiManagedExtensionEnv(baseEnv, 'pi', piEnv)
    }

    if (params.shouldInstallOmpExtensions && params.shouldPrepareOmpShadow) {
      const ompAllowed = isAllowed('omp')
      if (opts.isWsl && !ompAllowed) {
        // Exempt WSL guest OMP via its userData drvfs extension without writing into native Windows ~/.omp.
        const ompEnv = piTitlebarExtensionService.buildPtyEnv(
          id,
          params.preexistingOmpAgentDir,
          'omp',
          {
            materializeDefaultHome: false,
            cliOnPath: false,
            configDirName: '.omp',
            includeStatusExtension: true
          }
        )
        Object.assign(baseEnv, ompEnv)
        exposePiManagedExtensionEnv(baseEnv, 'omp', ompEnv)
      } else {
        const ompEnv = piTitlebarExtensionService.buildPtyEnv(
          id,
          params.preexistingOmpAgentDir,
          'omp',
          {
            materializeDefaultHome: params.explicitPiAgentKind === 'omp',
            cliOnPath: (opts.isWsl || ompAllowed) && opts.agentsOnPath?.has('omp') === true,
            includeStatusExtension: ompAllowed,
            // WSL loads the host-rooted managed extension through drvfs; guest storage stays separate.
            ...(opts.isWsl
              ? { configDirName: '.omp' }
              : baseEnv.PI_CONFIG_DIR !== undefined
                ? { configDirName: baseEnv.PI_CONFIG_DIR }
                : {})
          }
        )
        Object.assign(baseEnv, ompEnv)
        exposePiManagedExtensionEnv(baseEnv, 'omp', ompEnv)
      }
    } else if (params.shouldPrepareOmpShadow) {
      // Keep guarded OMP launches supplied with a fresh config even when its
      // managed status extension is disabled.
      Object.assign(baseEnv, piTitlebarExtensionService.buildFreshOmpEnv())
    }

    if (
      params.shouldInstallPrimeAgentExtensions &&
      params.piAgentKind === 'prime-agent' &&
      !opts.isWsl &&
      isAllowed('prime-agent')
    ) {
      const primeEnv = piTitlebarExtensionService.buildPtyEnv(
        id,
        params.preexistingPrimeAgentDir,
        'prime-agent',
        { materializeDefaultHome: params.explicitPiAgentKind === 'prime-agent' }
      )
      Object.assign(baseEnv, primeEnv)
      exposePiManagedExtensionEnv(baseEnv, 'prime-agent', primeEnv)
    }
  } else {
    // Nested PTYs must not inherit another agent's source/overlay state.
    restoreOrStripOverlayEnv(baseEnv, {
      primary: 'PI_CODING_AGENT_DIR',
      overlay: 'ORCA_PI_CODING_AGENT_DIR',
      source: 'ORCA_PI_SOURCE_AGENT_DIR'
    })
    restoreOrStripOverlayEnv(baseEnv, {
      primary: 'PI_CODING_AGENT_DIR',
      overlay: 'ORCA_OMP_CODING_AGENT_DIR',
      source: 'ORCA_OMP_SOURCE_AGENT_DIR'
    })
    if (params.shouldPrepareOmpShadow) {
      Object.assign(baseEnv, piTitlebarExtensionService.buildFreshOmpEnv())
    }
    delete baseEnv.ORCA_OMP_STATUS_EXTENSION
    delete baseEnv.ORCA_PRIME_AGENT_SOURCE_AGENT_DIR
    delete baseEnv.ORCA_PRIME_AGENT_STATUS_EXTENSION
  }
}
