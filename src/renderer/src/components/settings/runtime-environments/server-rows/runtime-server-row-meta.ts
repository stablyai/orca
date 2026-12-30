import {
  type PublicKnownRuntimeEnvironment,
  getOrcadSshDeployment
} from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'

import { WSL_PROJECTS_NEED_APP_CODE } from '#shared/remote-runtime/protocol/runtime-capability-degradation'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RuntimeServerRowState } from './runtime-server-row-state'
import {
  getRemoteServerUpdatePhaseLabel,
  isOldOrcadManualUpdate
} from '../updates/RemoteServerUpdateStatus'

export type RuntimeServerProblemLine = {
  text: string
  destructive: boolean
  /** What to do about it, for the details; its row line isn't an error to copy. */
  help?: string
}

export function getRuntimeServerRoute(
  environment: PublicKnownRuntimeEnvironment,
  targets: SshTarget[],
  t: Translate = translate
): string | null {
  const targetLabel = (targetId: string): string =>
    targets.find((target) => target.id === targetId)?.label ?? targetId
  const deployment = getOrcadSshDeployment(environment)
  if (deployment) {
    // Why not the host: the row's title already names it.
    return t('auto.components.settings.serverList.overYourSsh', 'Over your SSH connection')
  }
  if (environment.sshAccess) {
    return t('auto.components.settings.serverList.throughSsh', 'Through {{host}} → port {{port}}', {
      host: targetLabel(environment.sshAccess.sshTargetId),
      port: environment.sshAccess.remotePort
    })
  }
  return environment.connectionDependency === 'ssh-tunnel'
    ? t('auto.components.settings.RuntimeEnvironmentsPane.sshTunnelRequired', 'SSH tunnel required')
    : null
}

/** `orca serve` on Windows hosts no WSL distro; only the app on that computer does. */
function wslProjectsNeedAppLine(
  status: RuntimeStatus | null | undefined,
  t: Translate
): RuntimeServerProblemLine | null {
  const notice = status?.degradations?.find(({ code }) => code === WSL_PROJECTS_NEED_APP_CODE)
  if (!notice) {
    return null
  }
  return notice.reason === 'moved'
    ? {
        text: t(
          'auto.components.settings.serverList.wslProjectsMoved',
          'Some WSL projects open only in its Orca app'
        ),
        destructive: false,
        help: t(
          'auto.components.settings.serverList.wslProjectsMovedHelp',
          'The Orca app on that computer moved some projects to a WSL host, and orca serve can’t open them. Stop orca serve there and open the Orca app to use them.'
        )
      }
    : {
        text: t(
          'auto.components.settings.serverList.wslProjectsNeedApp',
          'Its WSL projects need the Orca app'
        ),
        destructive: false,
        help: t(
          'auto.components.settings.serverList.wslProjectsNeedAppHelp',
          'This server has projects inside a WSL distro. WSL hosts run only in the Orca app, so for these projects use the Orca app on that computer as the server instead of orca serve.'
        )
      }
}

/** Explain problems without repeating status; Last seen adds time to the Unreachable indicator. */
export function getRuntimeServerProblemLine(
  {
    environment,
    row,
    remoteUpdate,
    managedStatusError,
    managedSummary,
    managedUpdateAvailable = false,
    address,
    duplicateOfNames = [],
    now = Date.now()
  }: {
    environment: Pick<PublicKnownRuntimeEnvironment, 'lastUsedAt'>
    row: Pick<
      RuntimeServerRowState,
      | 'accessRevoked'
      | 'serverReplaced'
      | 'problem'
      | 'probeFailed'
      | 'compatibilityBlocked'
      | 'effectiveDetails'
    >
    remoteUpdate: RemoteServerUpdateEntry | undefined
    managedStatusError: string | null
    managedSummary: string | null
    /** The managed host reports an update the row menu can install; the row shows it instead of the hint. */
    managedUpdateAvailable?: boolean
    address: string | null
    /** Other saved servers with this one's host key: the same machine paired twice. */
    duplicateOfNames?: readonly string[]
    now?: number
  },
  t: Translate = translate,
  intlLocale?: string
): RuntimeServerProblemLine | null {
  // A refused pairing needs the user's action, which the generic failed-probe line would hide.
  if (row.accessRevoked || row.serverReplaced) {
    return { text: row.problem ?? '', destructive: true }
  }
  // Prioritize duplicate pairing because it prevents editing this host’s projects.
  if (duplicateOfNames.length > 0) {
    return {
      text: t(
        'auto.components.settings.RuntimeEnvironmentsPane.pairedTwice',
        'Same server as {{value0}}, paired twice. Remove one so its projects can be edited.',
        { value0: duplicateOfNames[0] }
      ),
      destructive: true
    }
  }
  if (managedStatusError) {
    return { text: managedStatusError, destructive: true }
  }
  if (managedSummary) {
    return { text: managedSummary, destructive: false }
  }
  if (remoteUpdate?.phase === 'failed' || remoteUpdate?.phase === 'waiting') {
    return {
      text: getRemoteServerUpdatePhaseLabel(remoteUpdate.phase, t),
      destructive: remoteUpdate.phase === 'failed'
    }
  }
  if (row.probeFailed) {
    const when = environment.lastUsedAt
      ? t('auto.components.settings.serverList.lastSeen', 'Last seen {{when}}', {
          when: formatUiRelativeTime(environment.lastUsedAt - now, intlLocale)
        })
      : t('auto.components.settings.serverList.neverConnected', 'Never connected')
    // Addresses distinguish otherwise identical unreachable rows.
    return { text: address ? `${when} · ${address}` : when, destructive: false }
  }
  if (row.problem) {
    return { text: row.problem, destructive: row.compatibilityBlocked }
  }
  // Orca updates an SSH-managed host from its row menu; that row shows the host's available update instead.
  // Until the host reports one, the hint stays so an outdated row keeps a cue.
  if (
    remoteUpdate?.phase === 'manual' &&
    !(remoteUpdate.managedOverSsh && managedUpdateAvailable) &&
    // An older server's row says "Manual update" beside its version instead.
    !isOldOrcadManualUpdate(remoteUpdate)
  ) {
    return {
      text: t('auto.components.settings.serverList.manualUpdate', 'Update Orca on the server host'),
      destructive: false
    }
  }
  return wslProjectsNeedAppLine(row.effectiveDetails?.runtimeStatus, t)
}

/** An older server needs one manual update before remote updates work; its row labels that. */
export function getRuntimeServerOldManualUpdate(
  remoteUpdate: RemoteServerUpdateEntry | undefined,
  managedUpdateAvailable: boolean
): RemoteServerUpdateEntry | null {
  return remoteUpdate?.phase === 'manual' &&
    !(remoteUpdate.managedOverSsh && managedUpdateAvailable) &&
    isOldOrcadManualUpdate(remoteUpdate)
    ? remoteUpdate
    : null
}
