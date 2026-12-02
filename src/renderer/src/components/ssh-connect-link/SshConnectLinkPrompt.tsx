import { useEffect } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { connectSshTargetFromStatusMenu } from '@/components/status-bar/host-connections/SshTargetStatusRow'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  closeSshConnectLink,
  useSshConnectLinkStore,
  type SshConnectLinkRequest
} from './ssh-connect-link-open'
import { openSshLinkedFolder } from './ssh-connect-link-folder-open'

function SshConnectLinkDetails({ request }: { request: SshConnectLinkRequest }): React.JSX.Element {
  const t = useTranslate()
  const rows = [
    { label: t('sshConnectLink.host', 'Host'), value: request.alias },
    { label: t('sshConnectLink.address', 'Address'), value: request.endpoint },
    ...(request.path ? [{ label: t('sshConnectLink.folder', 'Folder'), value: request.path }] : [])
  ]
  return (
    <dl className="space-y-1.5 rounded-md border border-border px-3 py-2.5">
      {rows.map((row) => (
        <div key={row.label} className="grid grid-cols-[5rem_minmax(0,1fr)] items-baseline gap-x-2">
          <dt className="text-xs text-muted-foreground">{row.label}</dt>
          <dd className="break-all font-mono text-xs">{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

function promptCopy(request: SshConnectLinkRequest): {
  title: string
  description: string
  confirmLabel: string
} {
  if (!request.connect) {
    return {
      title: translate('sshConnectLink.openTitle', 'Open a folder on {{alias}}?', {
        alias: request.alias
      }),
      description: translate(
        'sshConnectLink.openDescription',
        'A link asked Orca to add this folder on an SSH host as a project. Only open it if you opened the link.'
      ),
      confirmLabel: translate('sshConnectLink.open', 'Open')
    }
  }
  return {
    title: translate('sshConnectLink.title', 'Connect to {{alias}}?', { alias: request.alias }),
    description: request.path
      ? translate(
          'sshConnectLink.descriptionWithFolder',
          'A link asked Orca to connect to this SSH host and open a folder on it. Only connect if you opened the link.'
        )
      : translate(
          'sshConnectLink.description',
          'A link asked Orca to connect to this SSH host. Only connect if you opened the link.'
        ),
    confirmLabel: translate('sshConnectLink.connect', 'Connect')
  }
}

async function runSshConnectLink(request: SshConnectLinkRequest): Promise<void> {
  if (request.connect) {
    await connectSshTargetFromStatusMenu(request.targetId)
  }
  if (request.path) {
    await openSshLinkedFolder({
      alias: request.alias,
      targetId: request.targetId,
      path: request.path,
      connected: request.connect
    })
  }
}

/** Asks before a link connects a host (its new key is trusted on first use) or adds a project; the link alone does neither. */
export function SshConnectLinkPromptHost(): null {
  const request = useSshConnectLinkStore((state) => state.request)
  const confirm = useConfirmationDialog()
  useEffect(() => {
    if (!request) {
      return
    }
    const controller = new AbortController()
    void confirm({
      surface: 'security',
      ...promptCopy(request),
      details: <SshConnectLinkDetails request={request} />,
      signal: controller.signal
    }).then((confirmed) => {
      if (controller.signal.aborted) {
        return
      }
      closeSshConnectLink(request)
      if (confirmed) {
        void runSshConnectLink(request).catch((error: unknown) =>
          console.error('Failed to open the SSH link:', error)
        )
      }
    })
    return () => controller.abort()
  }, [confirm, request])
  return null
}
