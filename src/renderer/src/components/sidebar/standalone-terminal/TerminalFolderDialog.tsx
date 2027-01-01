import React, { useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { connectRunTargetHost } from '@/components/new-workspace/composer/connect-run-target-host'
import WorkspaceRunTargetCombobox from '@/components/new-workspace/run-target/WorkspaceRunTargetCombobox'
import { returnFocusFromBody } from '@/components/languages/focus-return'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import {
  type ComposerHostPairing,
  readComposerHostPairing
} from '@/lib/workspace/creation/composer-host-pairing'
import { getProjectHostSetupSelectionKey } from '@/lib/workspace/creation/project-host-setup-options'
import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import { RemoteFileBrowser } from '../host-path-browser/RemoteFileBrowser'
import { openStandaloneTerminal, openTerminalInPickedLocalFolder } from './open-standalone-terminal'
import { useStandaloneTerminalHosts } from './use-standalone-terminal-hosts'

type PickedHost = { hostId: ExecutionHostId; pairing?: ComposerHostPairing }

/** Picks the host and folder a terminal without a project starts in. */
export function TerminalFolderDialog({
  openerRef,
  onClose
}: {
  openerRef: React.RefObject<HTMLButtonElement | null>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [picked, setPicked] = useState<PickedHost>({ hostId: LOCAL_EXECUTION_HOST_ID })
  const options = useStandaloneTerminalHosts(picked.hostId)
  const selected = options.find((option) => option.hostId === picked.hostId)
  const host = parseRoutableExecutionHostId(picked.hostId)
  // The new terminal takes focus.
  const choseFolderRef = useRef(false)
  const closeForTerminal = (): void => {
    choseFolderRef.current = true
    onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="sm:max-w-lg"
        onCloseAutoFocus={() => {
          if (!choseFolderRef.current) {
            returnFocusFromBody(openerRef.current)
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('standaloneTerminal.open', 'Open terminal')}</DialogTitle>
          <DialogDescription>
            {t(
              'standaloneTerminal.folderDescription',
              'Choose a host and the folder the terminal starts in.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3">
          <WorkspaceRunTargetCombobox
            hostOptions={options}
            heading={t('standaloneTerminal.host', 'Host')}
            hostValue={selected?.id ?? null}
            onHostChange={(key) => {
              const next = options.find((option) => getProjectHostSetupSelectionKey(option) === key)
              if (next) {
                const { revision, installationId } = readComposerHostPairing(next.hostId)
                setPicked({ hostId: next.hostId, pairing: { revision, installationId } })
              }
            }}
            onConnectHost={connectRunTargetHost}
            recipes={[]}
            recipeValue={null}
          />
          {selected?.kind !== 'ready' ? (
            <p className="text-xs text-muted-foreground">
              {selected?.detail ??
                t('startPage.hostUnavailable', 'This host is unavailable. Choose another host.')}
            </p>
          ) : host?.kind === 'runtime' ? (
            <RemoteFileBrowser
              key={host.id}
              runtimeEnvironmentId={host.environmentId}
              purpose="terminal"
              onSelect={(path) => {
                closeForTerminal()
                void openStandaloneTerminal(host.id, path, picked.pairing)
              }}
              onCancel={onClose}
            />
          ) : (
            <Button
              variant="outline"
              className="self-start"
              onClick={() => void openTerminalInPickedLocalFolder({ onPicked: closeForTerminal })}
            >
              <FolderOpen />
              {t('standaloneTerminal.chooseFolder', 'Choose folder…')}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
