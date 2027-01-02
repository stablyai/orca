import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useCloneFolderOverride } from '../../sidebar/project-admission/clone-folder/use-clone-folder-override'
import { getProjectCloneCheckTarget } from '../../../store/projects/project-host-routing'
import { Download, FolderOpen } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  typedPathForHost,
  typedPathForHostOrRefuse
} from '@/runtime/hosts/wsl/typed-wsl-host-path-refusal'
import { withoutStrayTrailingSpaceOnHost } from '@/runtime/files/reads/runtime-server-directory-browser'
import { useTranslate } from '@/i18n/use-translate'
import { CreateProjectParentBrowser } from '@/components/sidebar/project-admission/create/CreateProjectLocationField'
import { withTrailingSpaceKept } from '@/components/sidebar/host-path-browser/remote-file-browser-entry-actions'
import {
  getProjectHostSetupSelectionKey,
  type NeedsSetupProjectHostOption
} from '@/lib/workspace/creation/project-host-setup-options'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { RepoKind } from '#shared/repository/repo-types'
import { pickLocalProjectLocationFolder } from './pick-local-project-folder'
import { CloneForm, ExistingFolderForm, LocationActionButton } from './SetProjectLocationForms'
import { ExistingCheckoutSuggestionList } from './ExistingCheckoutSuggestionList'
import { useExistingCheckoutSuggestions } from './use-existing-checkout-suggestions'
import { appStoreActions } from '@/store/actions'

type DialogView = 'choose' | 'existing' | 'clone' | 'browse'
type BrowseField = 'existing' | 'clone'

type SetProjectLocationDialogProps = {
  option: NeedsSetupProjectHostOption | null
  projectName: string
  projectKind: RepoKind
  defaultCloneUrl: string
  onClose: () => void
  onReady: (setupId: string) => void
}

export function SetProjectLocationDialog({
  option,
  projectName,
  projectKind,
  defaultCloneUrl,
  onClose,
  onReady
}: SetProjectLocationDialogProps): React.JSX.Element {
  const open = option !== null
  // Keep the last body through the close animation to avoid blanking it mid-exit.
  const [renderOption, setRenderOption] = useState(option)
  if (option !== null && option !== renderOption) {
    setRenderOption(option)
  }
  const activeOption = option ?? renderOption
  // Radix captures document Escape first; delegate browser back-out here so the form survives leaving the browser.
  const exitHostBrowser = useRef<(() => boolean) | null>(null)
  const hasUnsavedDraft = useRef(false)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose()
        }
      }}
    >
      <DialogContent
        data-testid="set-project-location-dialog"
        scrollable
        className="sm:max-w-lg"
        onInteractOutside={(event) => {
          // As `preventOutsideDismissWhenDirty`, which may not be handed a ref while rendering.
          if (hasUnsavedDraft.current) {
            event.preventDefault()
          }
        }}
        onEscapeKeyDown={(event) => {
          if (exitHostBrowser.current?.()) {
            // Radix only skips onDismiss when the escape was defaultPrevented.
            event.preventDefault()
          }
        }}
      >
        {activeOption ? (
          <SetProjectLocationDialogBody
            key={activeOption.id}
            option={activeOption}
            projectName={projectName}
            projectKind={activeOption.folderLink ? 'folder' : projectKind}
            defaultCloneUrl={defaultCloneUrl}
            exitHostBrowser={exitHostBrowser}
            hasUnsavedDraftRef={hasUnsavedDraft}
            onReady={onReady}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function SetProjectLocationDialogBody({
  option,
  projectName,
  projectKind,
  defaultCloneUrl,
  exitHostBrowser,
  hasUnsavedDraftRef,
  onReady
}: {
  option: NeedsSetupProjectHostOption
  projectName: string
  projectKind: RepoKind
  defaultCloneUrl: string
  exitHostBrowser: RefObject<(() => boolean) | null>
  hasUnsavedDraftRef: RefObject<boolean>
  onReady: (setupId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const setupProjectExistingFolder = appStoreActions.setupProjectExistingFolder
  const setupProjectClone = appStoreActions.setupProjectClone
  const [view, setView] = useState<DialogView>('choose')
  const [browseField, setBrowseField] = useState<BrowseField>('existing')
  const [setupPath, setSetupPath] = useState('')
  const [initialKind] = useState(projectKind)
  const [setupKind, setSetupKind] = useState<RepoKind>(projectKind)
  const [initialCloneUrl] = useState(defaultCloneUrl)
  const [cloneUrl, setCloneUrl] = useState(defaultCloneUrl)
  const [cloneDestination, setCloneDestination] = useState('')
  const { cloneFolder, cloneArgs, setCloneFolderName, checkCloneFolderTaken } =
    useCloneFolderOverride(cloneUrl, typedPathForHost(cloneDestination.trim(), option.hostId))
  const [isSubmitting, setIsSubmitting] = useState(false)
  const existingCheckouts = useExistingCheckoutSuggestions({
    hostId: option.hostId,
    projectName,
    projectKind,
    remoteUrl: defaultCloneUrl
  })
  const hasUnsavedDraft =
    isSubmitting ||
    setupPath !== '' ||
    setupKind !== initialKind ||
    cloneUrl !== initialCloneUrl ||
    cloneDestination !== '' ||
    cloneFolder !== null
  useLayoutEffect(() => {
    hasUnsavedDraftRef.current = hasUnsavedDraft
    return () => {
      hasUnsavedDraftRef.current = false
    }
  }, [hasUnsavedDraft, hasUnsavedDraftRef])
  // Clones may finish long after dismissal; do not retarget a composer the user has since moved to another host.
  const abandoned = useRef(false)
  useEffect(() => {
    // Reset on mount because StrictMode’s setup/cleanup/setup would otherwise permanently abandon this dialog.
    abandoned.current = false
    return () => {
      abandoned.current = true
    }
  }, [])
  const parsedHost = parseExecutionHostId(option.hostId)
  const remoteHost =
    parsedHost?.kind === 'ssh' || parsedHost?.kind === 'runtime' ? parsedHost : null
  const canClone = projectKind === 'git'
  const pathFields: Record<BrowseField, { value: string; set: (path: string) => void }> = {
    existing: { value: setupPath, set: setSetupPath },
    clone: { value: cloneDestination, set: setCloneDestination }
  }

  const browsing = view === 'browse' && remoteHost !== null
  useEffect(() => {
    exitHostBrowser.current = browsing
      ? () => {
          setView(browseField)
          return true
        }
      : null
    return () => {
      exitHostBrowser.current = null
    }
  }, [browseField, browsing, exitHostBrowser])

  const openHostBrowser = (field: BrowseField): void => {
    if (!remoteHost) {
      void pickLocalProjectLocationFolder(pathFields[field].set)
      return
    }
    setBrowseField(field)
    setView('browse')
  }

  const submitExistingFolder = async (typed: string, kind: RepoKind): Promise<void> => {
    if (!typed.trim()) {
      return
    }
    const path = typedPathForHostOrRefuse(typed, option.hostId)
    if (path === null) {
      return
    }
    setIsSubmitting(true)
    try {
      const result = await setupProjectExistingFolder({
        projectId: option.projectId,
        hostId: option.hostId,
        path: await withoutStrayTrailingSpaceOnHost(
          remoteHost?.kind === 'runtime' ? remoteHost.environmentId : null,
          path
        ),
        kind,
        displayName: projectName
      })
      if (result && !abandoned.current) {
        onReady(getProjectHostSetupSelectionKey({ id: result.setup.id, hostId: option.hostId }))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleCloneSubmit = async (): Promise<void> => {
    if (!cloneUrl.trim() || !cloneDestination.trim()) {
      return
    }
    if (typedPathForHostOrRefuse(cloneArgs.destination, option.hostId) === null) {
      return
    }
    setIsSubmitting(true)
    try {
      if (await checkCloneFolderTaken(getProjectCloneCheckTarget(option.hostId))) {
        return
      }
      const result = await setupProjectClone({
        projectId: option.projectId,
        hostId: option.hostId,
        ...cloneArgs,
        displayName: projectName
      })
      if (result && !abandoned.current) {
        onReady(getProjectHostSetupSelectionKey({ id: result.setup.id, hostId: option.hostId }))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  if (browsing && remoteHost) {
    return (
      <CreateProjectParentBrowser
        sshTargetId={remoteHost.kind === 'ssh' ? remoteHost.targetId : null}
        runtimeEnvironmentId={remoteHost.kind === 'runtime' ? remoteHost.environmentId : null}
        createParent={pathFields[browseField].value}
        onParentChange={(path) =>
          pathFields[browseField].set(browseField === 'clone' ? withTrailingSpaceKept(path) : path)
        }
        onClose={() => setView(browseField)}
      />
    )
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t(
            'auto.components.new.workspace.SetProjectLocationDialog.title',
            'Set project location'
          )}
        </DialogTitle>
        <DialogDescription>
          {t(
            'auto.components.new.workspace.SetProjectLocationDialog.description',
            'Choose where {{project}} lives on {{host}}.',
            { project: projectName, host: option.label }
          )}
        </DialogDescription>
      </DialogHeader>
      {view === 'choose' ? (
        <div className="space-y-2">
          <ExistingCheckoutSuggestionList
            state={existingCheckouts}
            disabled={isSubmitting}
            onUse={(path) => void submitExistingFolder(path, projectKind)}
          />
          <LocationActionButton
            icon={FolderOpen}
            title={t(
              'auto.components.new.workspace.SetProjectLocationDialog.browseFolder',
              'Browse folder'
            )}
            description={t(
              'auto.components.new.workspace.SetProjectLocationDialog.browseFolderHelp',
              'Use an existing checkout or folder on this host.'
            )}
            onClick={() => {
              setView('existing')
              // Local hosts get the native picker straight away — one click instead of two.
              if (!remoteHost && !setupPath) {
                void pickLocalProjectLocationFolder(setSetupPath)
              }
            }}
          />
          {canClone ? (
            <LocationActionButton
              icon={Download}
              title={t(
                'auto.components.new.workspace.SetProjectLocationDialog.cloneFromUrl',
                'Clone from URL'
              )}
              description={t(
                'auto.components.new.workspace.SetProjectLocationDialog.cloneFromUrlHelp',
                'Clone this repository onto {{host}}.',
                { host: option.label }
              )}
              onClick={() => setView('clone')}
            />
          ) : null}
        </div>
      ) : null}
      {view === 'existing' ? (
        <ExistingFolderForm
          setupPath={setupPath}
          setupKind={setupKind}
          isSubmitting={isSubmitting}
          onBack={() => setView('choose')}
          onPathChange={setSetupPath}
          onKindChange={option.folderLink ? undefined : setSetupKind}
          onBrowse={() => openHostBrowser('existing')}
          onSubmit={() => void submitExistingFolder(setupPath.trimStart(), setupKind)}
        />
      ) : null}
      {view === 'clone' ? (
        <CloneForm
          cloneUrl={cloneUrl}
          cloneDestination={cloneDestination}
          isSubmitting={isSubmitting}
          onBack={() => setView('choose')}
          onCloneUrlChange={setCloneUrl}
          onCloneDestinationChange={setCloneDestination}
          cloneFolder={cloneFolder}
          onCloneFolderNameChange={setCloneFolderName}
          onBrowse={() => openHostBrowser('clone')}
          onSubmit={() => void handleCloneSubmit()}
        />
      ) : null}
    </>
  )
}
