import { translate } from '@/i18n/i18n'
import {
  WSL_HOST_ADD_REFUSAL_COPY as ADD,
  WSL_LIST_DISTROS_COMMAND,
  wslSetVersion2Command,
  type WslHostAddRefusalCode
} from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import {
  getWslHostsPausedLabel,
  getWslHostServerFilesMissingLabel,
  getWslHostsTurnedOffLabel
} from '@/runtime/hosts/wsl/wsl-host-row-status'

export type WslHostCopyValues = {
  text: (name: string) => string | null
  count: (name: string) => number | null
}

// null = required params missing; the caller shows the host's English text.
export const WSL_HOST_ADD_REFUSAL_TRANSLATIONS: Record<
  WslHostAddRefusalCode,
  (values: WslHostCopyValues) => string | null
> = {
  turnedOff: () => getWslHostsTurnedOffLabel(),
  newWorkPaused: () => getWslHostsPausedLabel(),
  serverFilesMissing: () => getWslHostServerFilesMissingLabel(),
  alreadyAdded: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.alreadyAdded', ADD.alreadyAdded, { distro })
  },
  distroStopped: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.distroStopped', ADD.distroStopped, { distro })
  },
  distroStoppedInSetUp: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.distroStoppedInSetUp', ADD.distroStoppedInSetUp, {
          distro
        })
  },
  distroUnverifiable: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.distroUnverifiable', ADD.distroUnverifiable, {
          distro
        })
  },
  setUpCommandFailed: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.setUpCommandFailed', ADD.setUpCommandFailed, {
          distro
        })
  },
  setUpCommandUnanswered: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.setUpCommandUnanswered', ADD.setUpCommandUnanswered, {
          distro
        })
  },
  distroListUnavailable: () =>
    translate('sidebar.wslHosts.addErrors.distroListUnavailable', ADD.distroListUnavailable),
  wsl1: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.wsl1', ADD.wsl1, {
          distro,
          command: wslSetVersion2Command(distro)
        })
  },
  notRegistered: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.notRegistered', ADD.notRegistered, {
          distro,
          command: WSL_LIST_DISTROS_COMMAND
        })
  },
  nodeDownload: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.nodeDownload', ADD.nodeDownload, { distro })
  },
  nodeDownloadMirrorTried: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate(
          'sidebar.wslHosts.addErrors.nodeDownloadMirrorTried',
          ADD.nodeDownloadMirrorTried,
          { distro }
        )
  },
  nodeDownloadNoMirror: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.nodeDownloadNoMirror', ADD.nodeDownloadNoMirror, {
          distro
        })
  },
  diskFull: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.addErrors.diskFull', ADD.diskFull, { distro })
  },
  serverManagedOverSsh: ({ text }) => {
    const distro = text('distro')
    const server = text('server')
    return distro === null || server === null
      ? null
      : translate('sidebar.wslHosts.addErrors.serverManagedOverSsh', ADD.serverManagedOverSsh, {
          distro,
          server
        })
  },
  serverPairedByLink: ({ text }) => {
    const distro = text('distro')
    const server = text('server')
    return distro === null || server === null
      ? null
      : translate('sidebar.wslHosts.addErrors.serverPairedByLink', ADD.serverPairedByLink, {
          distro,
          server
        })
  },
  serverSavedHere: ({ text }) => {
    const distro = text('distro')
    const server = text('server')
    return distro === null || server === null
      ? null
      : translate('sidebar.wslHosts.addErrors.serverSavedHere', ADD.serverSavedHere, {
          distro,
          server
        })
  }
}
