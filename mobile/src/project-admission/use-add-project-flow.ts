import { useEffect, useRef, useState, type RefObject } from 'react'
import type { MobileWorkspaceRepo } from '../new-workspace/creation/forms/new-worktree-modal-types'
import { hostHomeRelativePath } from '../host-folders/host-folder-paths'
import type { HostFolder } from '../host-folders/HostFolderBrowserPage'
import { addHostProject, createHostProject, type HostPlaces } from './project-admission-operations'
import type { AddProjectPage, HostPath } from './add-project-flow-types'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'
import { useProjectClone } from './use-project-clone'
import { useCloneTargetCheck } from './use-clone-target-check'
import { useHostPlaces } from './use-host-places'
import { translate } from '../i18n/mobile-i18n'
import { hostRpcErrorText } from '../transport/rpc/rpc-refusal-message'
import { errorMessage } from '#shared/errors/error-message'
import { resolveRuntimePath } from '#shared/file-access/cross-platform-path'
import { joinHostBrowsePath } from '#shared/file-access/host-browse-paths'

/** What an add needs from the flow: where it runs, and who to tell, so a late answer knows its opening. */
type AddOnHost = {
  host: ProjectAdmissionHost | null
  opening: RefObject<number>
  onAdded: (repo: MobileWorkspaceRepo, host: ProjectAdmissionHost, startedIn: number) => void
}

/** Adding a folder the computer already has. */
function useFolderAdd({ host, opening, onAdded }: AddOnHost) {
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<{ path: string; message: string } | null>(null)

  async function addFolder(folder: HostFolder): Promise<void> {
    if (!host || adding) {
      return
    }
    setAdding(true)
    setAddError(null)
    const startedIn = opening.current
    try {
      // The button said which: a Git checkout, or a plain folder (no worktrees or source control).
      const repo = await addHostProject(
        host.client,
        folder.path,
        folder.isGitRepo ? 'git' : 'folder'
      )
      onAdded(repo, host, startedIn)
    } catch (error) {
      if (startedIn === opening.current) {
        setAddError({ path: folder.path, message: hostRpcErrorText(error, translate) })
      }
    } finally {
      setAdding(false)
    }
  }

  return { view: { adding, addError, addFolder }, clearError: () => setAddError(null) }
}

/** The New repository form: its name, the folder it goes in, and the create itself. */
function useCreateForm({
  host,
  hostPlaces,
  opening,
  onAdded
}: AddOnHost & { hostPlaces: HostPlaces | null }) {
  const [name, setName] = useState('')
  const [createIn, setCreateIn] = useState<HostPath | null>(null)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<{ name: string; message: string } | null>(null)
  const parent = pathOnHost(createIn, host) ?? hostPlaces?.defaultParent ?? null
  const trimmed = name.trim()

  async function create(): Promise<void> {
    if (!host || !parent || !trimmed || creating) {
      return
    }
    setCreating(true)
    setError(null)
    const startedIn = opening.current
    try {
      const repo = await createHostProject(host.client, parent, trimmed)
      if (startedIn === opening.current) {
        setName('')
      }
      onAdded(repo, host, startedIn)
    } catch (failure) {
      if (startedIn === opening.current) {
        setError({ name: trimmed, message: errorMessage(failure) })
      }
    } finally {
      setCreating(false)
    }
  }

  function pickParent(picked: HostPath): void {
    setCreateIn(picked)
    const flavor = hostPlaces?.pathFlavor === 'win32' ? 'windows' : 'posix'
    const resolved = (path: string) => resolveRuntimePath(path, '.', flavor)
    // The same folder spelled another way keeps its refusal.
    if (!parent || resolved(picked.path) !== resolved(parent)) {
      setError(null)
    }
  }

  return {
    view: {
      name,
      setName: (value: string) => {
        setName(value)
        setError(null)
      },
      parent,
      creating,
      error: error?.name === trimmed ? error.message : null,
      create
    },
    hasTyped: trimmed !== '',
    pickParent,
    clearError: () => setError(null)
  }
}

function pathOnHost(picked: HostPath | null, host: ProjectAdmissionHost | null): string | null {
  return picked && host && picked.hostKey === host.key ? picked.path : null
}

export function useAddProjectFlow<Tag = undefined>(args: {
  hosts: readonly ProjectAdmissionHost[]
  cloneScope?: string
  /** The project is on its host: pick it. Runs even after the sheets closed, for a clone left running.
   *  `tag` is what `open` was given when that add started, so a late clone answers its own opener. */
  onAdded: (
    repo: MobileWorkspaceRepo,
    host: ProjectAdmissionHost,
    tag: Tag | undefined,
    /** False for a background clone that no longer owns the visible page. */
    current: boolean
  ) => void
  /** Back from the first view. */
  onExit: () => void
  /** The owning drawer's own view state, when it has one (New workspace's transitionDrawer); else the flow
   *  keeps its page and the owner shows it as the content of its one drawer. */
  nav?: { page: AddProjectPage | null; go: (page: AddProjectPage | null) => void }
}) {
  const { hosts } = args
  // The newest onAdded: a clone settles minutes after the render that started it.
  const onAddedRef = useRef(args.onAdded)
  useEffect(() => {
    onAddedRef.current = args.onAdded
  })
  const [ownPage, setOwnPage] = useState<AddProjectPage | null>(null)
  const page = args.nav ? args.nav.page : ownPage
  // The page now, for work that settles later: a clone left running must not move a drawer that moved on.
  const pageNow = useRef(page)
  useEffect(() => {
    pageNow.current = page
  })
  const [start, setStart] = useState<AddProjectPage>('choose')
  // Counts openings, so a clone left running knows whether the sheets showing are still its own.
  const opening = useRef(0)
  const [tag, setTag] = useState<Tag | undefined>(undefined)
  const [hostKey, setHostKey] = useState<string | null>(null)
  // A chosen computer that drops out leaves none chosen: never quietly another, with its paths.
  const host =
    hostKey === null
      ? (hosts[0] ?? null)
      : (hosts.find((candidate) => candidate.key === hostKey) ?? null)

  const [url, setUrl] = useState('')
  const [givenUrl, setGivenUrl] = useState('')
  const [cloneName, setCloneName] = useState('')
  const [cloneInto, setCloneInto] = useState<HostPath | null>(null)
  const projectClone = useProjectClone<Tag>(
    args.cloneScope,
    hosts,
    host?.key,
    (repo, cloneHost, cloneTag, startedIn) => {
      setUrl('')
      setCloneName('')
      landed(repo, cloneHost, cloneTag, startedIn, true)
    }
  )
  const { job: cloneJob, setJob: setCloneJob, retry } = projectClone

  const viewHost =
    page === 'clone' && projectClone.owner !== host?.key
      ? (hosts.find((candidate) => candidate.key === projectClone.owner) ?? null)
      : host
  const { hostPlaces, placesError } = useHostPlaces(viewHost, page === 'clone' || page === 'create')

  const addOnHost: AddOnHost = {
    host,
    opening,
    onAdded: (repo, on, startedIn) => landed(repo, on, tag, startedIn)
  }
  const folderAdd = useFolderAdd(addOnHost)
  const createForm = useCreateForm({ ...addOnHost, hostPlaces })

  // Views swap in place inside one drawer, so there is no second sheet to wait out.
  function go(next: AddProjectPage | null): void {
    if (args.nav) {
      args.nav.go(next)
    } else {
      setOwnPage(next)
    }
  }

  function open(way: AddProjectPage, options: { cloneUrl?: string; tag?: Tag } = {}): void {
    opening.current += 1
    // The computer is fixed for the opening (one that dropped out isn't kept): it never shifts under a view.
    if (hostKey === null || !hosts.some((candidate) => candidate.key === hostKey)) {
      setHostKey(hosts[0]?.key ?? null)
      // Returning to the original computer keeps its Cancel row without reopening its lost view.
      setCloneJob((job) => (job.status === 'lost' && job.operationId ? { status: 'idle' } : job))
    }
    setStart(way)
    setTag(options.tag)
    folderAdd.clearError()
    createForm.clearError()
    if (options.cloneUrl !== undefined && cloneJob.status !== 'cloning') {
      setUrl(options.cloneUrl)
      setGivenUrl(options.cloneUrl)
      setCloneName('')
      setCloneJob({ status: 'idle' })
    }
    go(way)
  }

  /** Back from a sheet: to the chooser it came from, or out of the flow. */
  function back(from: AddProjectPage): void {
    if (folderAdd.view.adding || createForm.view.creating) {
      return
    }
    if (from === 'clone') {
      setCloneJob((job) => (job.status === 'lost' ? { status: 'idle' } : job))
    }
    if (from === 'cloneInto') {
      go('clone')
    } else if (from === 'createIn') {
      go('create')
    } else if (
      (from !== start && start === 'choose') ||
      (from !== 'choose' && from === start && hosts.length > 1)
    ) {
      // A sheet opened directly (New workspace's empty state) goes back to where another computer can be chosen.
      setStart('choose')
      go('choose')
    } else {
      exit()
    }
  }

  function close(): void {
    if (pageNow.current !== null) {
      go(null)
    }
  }

  const into = pathOnHost(cloneInto, host) ?? hostPlaces?.defaultParent ?? null
  const trimmedUrl = url.trim()
  const trimmedCloneName = cloneName.trim()
  // Text a close would drop. The link Tasks fills in is not typed, and a clone on its way has used its own.
  const hasTyped =
    page === 'clone' || page === 'cloneInto'
      ? (cloneJob.status === 'idle' || cloneJob.status === 'failed') &&
        (trimmedCloneName !== '' || (trimmedUrl !== '' && trimmedUrl !== givenUrl))
      : (page === 'create' || page === 'createIn') && createForm.hasTyped
  // The host derives the folder from the URL and says whether it is taken, as the desktop asks it.
  // Only while the Clone sheet shows: a closed sheet's check would load the host for nothing.
  const checking =
    page === 'clone' && (cloneJob.status === 'idle' || (cloneJob.status === 'failed' && !retry))
  const cloneCheck = useCloneTargetCheck({
    target:
      checking && host && into && trimmedUrl
        ? { client: host.client, url: trimmedUrl, destination: into, folderName: trimmedCloneName }
        : null
  })

  // A recovered cancellation can appear on a different computer’s form. Keep the original spelling.
  const clonePath =
    into && cloneCheck?.status === 'checked' && hostPlaces
      ? hostHomeRelativePath(
          joinHostBrowsePath(into, cloneCheck.check.folderName, hostPlaces.pathFlavor),
          hostPlaces.home
        )
      : null

  async function clone(): Promise<void> {
    if (!host || !into || cloneCheck?.status !== 'checked' || cloneCheck.check.status !== 'free') {
      return
    }
    // A clone into a directory we did not create cannot promise safe cancellation cleanup.
    const cloneHost = cloneCheck.check.existingDirectory
      ? { ...host, supportsCloneCancel: false }
      : host
    await projectClone.start(
      {
        host: cloneHost,
        name: cloneCheck.check.folderName,
        displayPath: clonePath ?? cloneCheck.check.folderName,
        target: {
          url: trimmedUrl,
          destination: into,
          ...(trimmedCloneName ? { folderName: trimmedCloneName } : {})
        }
      },
      tag,
      opening.current
    )
  }

  function leaveSettledClone(): void {
    setCloneJob((job) =>
      job.status === 'failed' || job.status === 'lost' ? { status: 'idle' } : job
    )
  }

  /** Added: close the views only if this opening still owns them, and hand the project to the opener. */
  function landed(
    repo: MobileWorkspaceRepo,
    on: ProjectAdmissionHost,
    landedTag: Tag | undefined,
    startedIn: number,
    fromClone = false
  ) {
    const current =
      startedIn === opening.current &&
      (!fromClone || pageNow.current === null || pageNow.current === 'clone')
    if (current) {
      close()
    }
    onAddedRef.current(repo, on, landedTag, current)
  }

  function pickParent(folder: HostFolder): void {
    if (!host) {
      return
    }
    const picked = { hostKey: host.key, path: folder.path }
    if (page === 'cloneInto') {
      setCloneInto(picked)
      leaveSettledClone()
      go('clone')
    } else {
      createForm.pickParent(picked)
      go('create')
    }
  }

  function chooseHost(key: string): void {
    if (key === host?.key) {
      return
    }
    setHostKey(key)
    folderAdd.clearError()
    createForm.clearError()
    leaveSettledClone()
  }

  /** Out of the flow from any sheet, as Back from the first one is. */
  function exit(): void {
    leaveSettledClone()
    close()
    args.onExit()
  }

  return {
    page,
    open,
    back,
    close,
    exit,
    go,
    hosts,
    host: viewHost,
    chooseHost,
    hostPlaces,
    placesError,
    hasTyped,
    folder: folderAdd.view,
    cloneForm: {
      url,
      // An edit after a failure is a new clone: back to checking it.
      setUrl: (value: string) => {
        setUrl(value)
        leaveSettledClone()
      },
      name: cloneName,
      setName: (value: string) => {
        setCloneName(value)
        leaveSettledClone()
      },
      into,
      check: cloneCheck,
      path: clonePath,
      job: cloneJob,
      clone,
      retry: retry ? () => retry(opening.current) : null,
      cancel: projectClone.cancel,
      cancellation: projectClone.cancellation,
      lost: projectClone.lost
    },
    createForm: createForm.view,
    pickParent
  }
}

export type AddProjectFlow<Tag = undefined> = ReturnType<typeof useAddProjectFlow<Tag>>
