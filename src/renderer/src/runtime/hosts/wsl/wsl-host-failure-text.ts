import { translate } from '@/i18n/i18n'
import {
  WSL_HOST_STATUS_DETAIL_COPY as DETAIL,
  type WslHostCopyParams,
  type WslHostStatusDetailCode
} from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import {
  WSL_HOST_ADD_REFUSAL_TRANSLATIONS as ADD_COPY,
  type WslHostCopyValues as Values
} from '@/runtime/hosts/wsl/wsl-host-add-refusal-translations'

const DETAIL_COPY: Record<WslHostStatusDetailCode, (values: Values) => string | null> = {
  runningListUnavailable: () =>
    translate(
      'sidebar.wslHosts.statusDetails.runningListUnavailable',
      DETAIL.runningListUnavailable
    ),
  guestUnanswered: () =>
    translate('sidebar.wslHosts.statusDetails.guestUnanswered', DETAIL.guestUnanswered),
  orcadUnanswered: () =>
    translate('sidebar.wslHosts.statusDetails.orcadUnanswered', DETAIL.orcadUnanswered),
  restartGaveUp: ({ text, count: readCount }) => {
    const distro = text('distro')
    const count = readCount('count')
    if (distro === null || count === null) {
      return null
    }
    return translate('sidebar.wslHosts.statusDetails.restartGaveUp', DETAIL.restartGaveUp.other, {
      distro,
      count,
      defaultValue_one: DETAIL.restartGaveUp.one
    })
  },
  serviceUnconfirmed: () =>
    translate('sidebar.wslHosts.statusDetails.serviceUnconfirmed', DETAIL.serviceUnconfirmed),
  distroStoppedMeanwhile: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.distroStoppedMeanwhile',
          DETAIL.distroStoppedMeanwhile,
          { distro }
        )
  },
  removeCommandFailed: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.removeCommandFailed',
          DETAIL.removeCommandFailed,
          {
            distro
          }
        )
  },
  removeCommandUnanswered: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.removeCommandUnanswered',
          DETAIL.removeCommandUnanswered,
          {
            distro
          }
        )
  },
  peerCheckFailed: ({ text }) => {
    const detail = text('detail')
    return detail === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.peerCheckFailed', DETAIL.peerCheckFailed, {
          detail
        })
  },
  runsAsOtherUser: ({ text }) => {
    const user = text('user')
    const defaultUser = text('defaultUser')
    return user === null || defaultUser === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.runsAsOtherUser', DETAIL.runsAsOtherUser, {
          user,
          defaultUser
        })
  },
  serverIdentityReset: () =>
    translate('sidebar.wslHosts.statusDetails.serverIdentityReset', DETAIL.serverIdentityReset),
  removalUnrecorded: ({ text }) => {
    const detail = text('detail')
    return detail === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.removalUnrecorded', DETAIL.removalUnrecorded, {
          detail
        })
  },
  restartChatsRunning: ({ count: readCount }) => {
    const count = readCount('count')
    return count === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.restartChatsRunning',
          DETAIL.restartChatsRunning.other,
          {
            count,
            defaultValue_one: DETAIL.restartChatsRunning.one
          }
        )
  },
  restartCountUnanswered: () =>
    translate(
      'sidebar.wslHosts.statusDetails.restartCountUnanswered',
      DETAIL.restartCountUnanswered
    ),
  removeChatsRunning: ({ count: readCount }) => {
    const count = readCount('count')
    return count === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.removeChatsRunning',
          DETAIL.removeChatsRunning.other,
          {
            count,
            defaultValue_one: DETAIL.removeChatsRunning.one
          }
        )
  },
  installLockWait: ({ count: readCount }) => {
    const count = readCount('count')
    return count === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.installLockWait', DETAIL.installLockWait.other, {
          count,
          defaultValue_one: DETAIL.installLockWait.one
        })
  },
  installLockWaitGivesUp: ({ count: readCount }) => {
    const count = readCount('count')
    return count === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.installLockWaitGivesUp',
          DETAIL.installLockWaitGivesUp.other,
          { count, defaultValue_one: DETAIL.installLockWaitGivesUp.one }
        )
  },
  installLockWaitHolderGone: () =>
    translate(
      'sidebar.wslHosts.statusDetails.installLockWaitHolderGone',
      DETAIL.installLockWaitHolderGone
    ),
  downloadingNode: () =>
    translate('sidebar.wslHosts.statusDetails.downloadingNode', DETAIL.downloadingNode),
  downloadingNodeSized: ({ count }) => {
    const mb = count('mb')
    return mb === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.downloadingNodeSized',
          DETAIL.downloadingNodeSized,
          { mb }
        )
  },
  setAsideServerRunning: ({ text, count }) => {
    const distro = text('distro')
    const pid = count('pid')
    return distro === null || pid === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.setAsideServerRunning',
          DETAIL.setAsideServerRunning,
          { distro, pid }
        )
  },
  setAsidePortHere: ({ text, count }) => {
    const distro = text('distro')
    const port = count('port')
    return distro === null || port === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.setAsidePortHere', DETAIL.setAsidePortHere, {
          distro,
          port
        })
  },
  setAsidePortOtherDistro: ({ count }) => {
    const port = count('port')
    return port === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.setAsidePortOtherDistro',
          DETAIL.setAsidePortOtherDistro,
          { port }
        )
  },
  setAsidePortInUse: ({ text, count }) => {
    const distro = text('distro')
    const port = count('port')
    return distro === null || port === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.setAsidePortInUse', DETAIL.setAsidePortInUse, {
          distro,
          port
        })
  },
  setAsideHolderUnproven: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.setAsideHolderUnproven',
          DETAIL.setAsideHolderUnproven,
          { distro }
        )
  },
  setAsideOtherDisk: ({ text }) => {
    const distro = text('distro')
    const folder = text('folder')
    return distro === null || folder === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.setAsideOtherDisk', DETAIL.setAsideOtherDisk, {
          distro,
          folder
        })
  },
  setAsideNoNetworkList: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.setAsideNoNetworkList',
          DETAIL.setAsideNoNetworkList,
          { distro }
        )
  },
  setAsideNoProcessList: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.setAsideNoProcessList',
          DETAIL.setAsideNoProcessList,
          { distro }
        )
  },
  setAsideContainer: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.setAsideContainer', DETAIL.setAsideContainer, {
          distro
        })
  },
  setAsideUnanswered: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.setAsideUnanswered', DETAIL.setAsideUnanswered, {
          distro
        })
  },
  setAsideMoveFailed: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.setAsideMoveFailed', DETAIL.setAsideMoveFailed, {
          distro
        })
  },
  setAsideUnfinished: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.setAsideUnfinished', DETAIL.setAsideUnfinished, {
          distro
        })
  },
  unrecordedServer: ({ text }) => {
    const distro = text('distro')
    const command = text('command')
    return distro === null || command === null
      ? null
      : translate('sidebar.wslHosts.statusDetails.unrecordedServer', DETAIL.unrecordedServer, {
          distro,
          command
        })
  },
  unrecordedServerBusy: ({ text }) => {
    const distro = text('distro')
    return distro === null
      ? null
      : translate(
          'sidebar.wslHosts.statusDetails.unrecordedServerBusy',
          DETAIL.unrecordedServerBusy,
          { distro }
        )
  }
}

function isCopyCode<Code extends string>(copy: Record<Code, unknown>, code: unknown): code is Code {
  return typeof code === 'string' && Object.hasOwn(copy, code)
}

function codedText<Code extends string>(
  copy: Record<Code, (values: Values) => string | null>,
  english: string,
  code: unknown,
  params: WslHostCopyParams | undefined
): string {
  if (!isCopyCode(copy, code)) {
    return english
  }
  const values: Values = {
    text: (name) => (typeof params?.[name] === 'string' ? params[name] : null),
    count: (name) => (typeof params?.[name] === 'number' ? params[name] : null)
  }
  return copy[code](values) ?? english
}

/** Unknown codes (newer main) and uncoded refusals (verbatim errors) show main's English. */
export function wslHostAddRefusalMessage(refusal: {
  message: string
  errorCode?: string
  errorParams?: WslHostCopyParams
}): string {
  const { message, errorCode, errorParams } = refusal
  // A set-aside Add refuses in the host row's words.
  return isCopyCode(DETAIL_COPY, errorCode)
    ? codedText(DETAIL_COPY, message, errorCode, errorParams)
    : codedText(ADD_COPY, message, errorCode, errorParams)
}

export function wslHostStatusDetailMessage(status: {
  detail: string | null
  detailCode?: string
  detailParams?: WslHostCopyParams
}): string | null {
  return status.detail === null
    ? null
    : codedText(DETAIL_COPY, status.detail, status.detailCode, status.detailParams)
}

export function wslHostStopReasonMessage(stop: {
  reason: string
  reasonCode?: string
  reasonParams?: WslHostCopyParams
}): string {
  return codedText(DETAIL_COPY, stop.reason, stop.reasonCode, stop.reasonParams)
}
