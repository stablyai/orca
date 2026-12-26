import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import { ORCAD_MIGRATION_SSH_RELAY_SOURCE_KIND } from '../../../shared/orcad-migration/orcad-migration-source-kind'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { collectOrcadMigrationSourceCatalog } from '../../persistence/migrating-orcad-catalog/source/catalog/orcad-source-catalog'
import type { Store } from '../../persistence/loading-store/store'
import { createOrcadMigrationManifest } from '../../persistence/migrating-orcad-catalog/source/catalog/orcad-migration-manifest-export'
import { IDENTITY_ORCAD_MIGRATION_PATH_REWRITER } from '../../persistence/migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import type {
  OrcadMigrationSource,
  OrcadMigrationSourceCutoverPort
} from '../../managed-server/migration/cutover/orcad-migration-source'
import { assertOrcadMigrationSourceUnchanged } from './orcad-migration-source-assertions'
import {
  fenceOrcadMigrationSource,
  releaseOrcadMigrationFence,
  resolveOrcadMigrationFence
} from './orcad-migration-source-fence'
import {
  assessOrcadMigrationTerminals,
  retireProvenExitedLeases,
  type CensusHostRelayTerminals
} from './orcad-migration-terminal-gate'
import type { SshTargetOrcadClaims } from '../targets/ssh-target-orcad-claims'
import type { OrcadMigrationPreflightStore } from '../targets/ssh-target-orcad-preflight'
import type { OrcadMigrationPaneLeasePredicate } from './orcad-migration-bridged-panes'

type SshRelayCutoverDeps = {
  userDataPath: string
  store: OrcadMigrationPreflightStore
  claims: SshTargetOrcadClaims
  /** Rebuild copied stores for every check so later edits remain visible. */
  freshSource?: () => OrcadMigrationPreflightStore
  signal?: AbortSignal
}

export function sshRelayMigrationCutoverPort(
  deps: SshRelayCutoverDeps
): OrcadMigrationSourceCutoverPort {
  return {
    verifyFence: (cutover) =>
      assertOrcadMigrationSourceUnchanged(
        { userDataPath: deps.userDataPath, store: deps.freshSource?.() ?? deps.store },
        cutover
      ),
    releaseFence: (cutover) => releaseOrcadMigrationFence(deps, cutover)
  }
}

export function createSshRelayMigrationSource(
  deps: SshRelayCutoverDeps & {
    store: OrcadMigrationPreflightStore &
      Pick<Store, 'getSshRemotePtyLeases'> &
      StorePartsPick<{ sshLeases: 'markSshRemotePtyLease' }>
    target: SshTarget
    /** Every relay endpoint on the host's account; without it exit can never be proven. */
    censusHost?: CensusHostRelayTerminals | null
    isBridgedPaneLease?: OrcadMigrationPaneLeasePredicate
  }
): OrcadMigrationSource {
  const { userDataPath, store, target } = deps
  return {
    ...sshRelayMigrationCutoverPort(deps),
    kind: ORCAD_MIGRATION_SSH_RELAY_SOURCE_KIND,
    journalKey: target.id,
    collectCatalog: () => collectOrcadMigrationSourceCatalog(store, target),
    exportManifest: (options = {}) =>
      createOrcadMigrationManifest(store, target, {
        ...options,
        rewrite: IDENTITY_ORCAD_MIGRATION_PATH_REWRITER
      }),
    assessTerminals: () => assessOrcadMigrationTerminals(store, target.id, deps.censusHost),
    retireProvenExitedTerminals: (proof) => retireProvenExitedLeases(store, target.id, proof),
    resolveFence: () => resolveOrcadMigrationFence(userDataPath, target),
    acquireFence: (args) =>
      fenceOrcadMigrationSource({
        userDataPath,
        store,
        claims: deps.claims,
        targetId: target.id,
        isBridgedPaneLease: deps.isBridgedPaneLease,
        ...args
      })
  }
}
