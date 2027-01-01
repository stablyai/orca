import type { AcpStructuredLaunchPartDeps } from './acp-launch-invocation'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { openCodePredictionSource } from '../../opencode/acp/opencode-prediction-source'
import { removeTreeKeepingLinkTargets, type AcpInstructionsLaunch } from './acp-instructions'

type PredictionAgent = 'omp' | 'opencode' | null

export function privatePredictionAgent(
  agent: string,
  basis: StructuredAgentLaunchBasis,
  enabled?: () => boolean
): PredictionAgent {
  if (agent !== 'omp' && agent !== 'opencode' && agent !== 'opencode2') {
    return null
  }
  if (basis.toolFree || basis.readOnly || !enabled?.() || basis.record.location.wslDistro) {
    return null
  }
  return agent === 'omp' ? 'omp' : 'opencode'
}

export function planAcpPrediction(
  agent: PredictionAgent,
  versions: { launchedVersion: string | null; probedVersion: string | null },
  disabled: boolean
) {
  const { launchedVersion, probedVersion } = versions
  const plugin =
    !disabled &&
    agent === 'opencode' &&
    launchedVersion === '2.7.0' &&
    probedVersion === launchedVersion
  return {
    instructions: plugin ? { predictionPlugin: openCodePredictionSource() } : {},
    omp: !disabled && agent === 'omp' && launchedVersion === '19.9.1'
  }
}

export async function acpPredictionLaunch(
  plan: ReturnType<typeof planAcpPrediction>,
  deps: Pick<AcpStructuredLaunchPartDeps, 'dataDirectory' | 'prepareOmpPrediction'>,
  instructions: AcpInstructionsLaunch | null,
  env: Record<string, string>
) {
  const omp = plan.omp
    ? await deps.prepareOmpPrediction?.(deps.dataDirectory).catch(() => null)
    : null
  if (!omp) {
    const predictionDirectory = instructions?.env?.ORCA_CHAT_PREDICTION_DIR
    return { args: [], fields: predictionDirectory ? { predictionDirectory } : {} }
  }
  env.ORCA_OMP_PREDICTION_DIR = omp.directory
  return {
    args: ['--extension', omp.extension],
    fields: {
      predictionDirectory: omp.directory,
      release: async () => {
        try {
          await instructions?.release?.()
        } finally {
          await removeTreeKeepingLinkTargets(omp.directory)
        }
      }
    }
  }
}
