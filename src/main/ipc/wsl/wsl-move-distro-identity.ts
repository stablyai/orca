/** Whether a distro is still the one its projects moved into, read from the registry each time. */
import { findWslHostDeployment } from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { wslMoveJournalKey } from '../../../shared/wsl-move/wsl-move-cutover'
import { readWslMoveChainSummary } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import type { WslMovedDistroVerdict } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-external-transitions'
import {
  wslMovedDistroVerdict,
  withAcceptedWslDistro,
  type WslMoveFinishedMove
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-moved-distro-check'
import { readWslDistroRegistrations } from '../../wsl/discovery/wsl-distro-registry-id'
import { defaultWslOrcadEnvironmentId } from '../../wsl/orcad/wsl-orcad-deploy'
import { currentWslMoveOrchestrator } from './wsl-move-orchestrator-start'

/** The finished moves' GUIDs and the saved host's; with none known there is nothing to compare. */
export async function checkWslMovedDistro(
  userDataPath: string,
  distro: string,
  finished: WslMoveFinishedMove | null
): Promise<WslMovedDistroVerdict> {
  if (process.platform !== 'win32') {
    return 'present'
  }
  const saved = await findWslHostDeployment(userDataPath, defaultWslOrcadEnvironmentId(distro))
  const moves = finished ? [finished, ...(finished.earlier ?? [])] : []
  const guids = [saved?.distroId, ...moves.map((move) => move.distroGuid)].filter(
    (guid) => guid !== undefined
  )
  if (guids.length === 0 && !finished) {
    return 'present'
  }
  const verdict = wslMovedDistroVerdict(await readWslDistroRegistrations(), distro, guids)
  // Nothing moved there, or no id to compare: an unreadable registry holds nothing up.
  return verdict === 'unknown' && (guids.length === 0 || !finished) ? 'present' : verdict
}

/** For the move itself: a new GUID the user accepted with Move to host counts as the distro's own. */
export async function checkWslMoveDistroNow(
  userDataPath: string,
  distro: string
): Promise<WslMovedDistroVerdict> {
  const key = wslMoveJournalKey(distro)
  const { finished } = readWslMoveChainSummary(userDataPath, key)
  const orchestrator = currentWslMoveOrchestrator()
  const accepted = orchestrator
    ?.list()
    .find((record) => wslMoveJournalKey(record.distro) === key)?.acceptedDistro
  const verdict = await checkWslMovedDistro(
    userDataPath,
    distro,
    finished && withAcceptedWslDistro(finished, accepted)
  )
  // An unread choice may have accepted this very distro.
  return verdict === 'replaced' && orchestrator?.choicesLoaded === false ? 'unknown' : verdict
}
