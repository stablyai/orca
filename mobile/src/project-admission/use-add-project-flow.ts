import { useEffect, useRef, useState } from 'react'
import { joinHostBrowsePath } from '../../../src/shared/file-access/host-browse-paths'
import type { MobileWorkspaceRepo } from '../new-workspace/creation/forms/new-worktree-modal-types'
import type { HostFolder } from '../host-folders/HostFolderBrowserPage'
import {
  addHostProject,
  readHostPlaces,
  type CloneTarget,
  type HostPlaces,
  cloneHostProject,
  createHostProject
} from './project-admission-operations'
import type { AddProjectPage, CloneJob, HostPath } from './add-project-flow-types'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { useCloneTargetCheck } from './use-clone-target-check'

// Read when Clone is pressed, never during render.
function cloneStartTime(): number {
  return Date.now()
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useAddProjectFlow<Tag = undefined>(args: {
  hosts: readonly ProjectAdmissionHost[]
  /** The project is on its host: pick it. Runs even after the sheets closed, for a clone left running.
   *  `tag` is what `open` was given when that add started, so a late clone answers its own opener. */
  onAdded: (
    repo: MobileWorkspaceRepo,
    host: ProjectAdmissionHost,
    tag: Tag | undefined,
    /** False for a clone left running that lands after another add opened: its sheets aren't this one's. */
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
  const onHost = (picked: HostPath | null) =>
    picked && host && picked.hostKey === host.key ? picked.path : null

  // Read once per computer for this flow; at most one entry per computer it offers.
  const [places, setPlaces] = useState<ReadonlyMap<string, HostPlaces>>(() => new Map())
  const hostPlaces = host ? (places.get(host.key) ?? null) : null
  const [placesError, setPlacesError] = useState<string | null>(null)

  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  const [url, setUrl] = useState('')
  const [cloneName, setCloneName] = useState('')
  const [cloneInto, setCloneInto] = useState<HostPath | null>(null)
  const [cloneJob, setCloneJob] = useState<CloneJob>({ status: 'idle' })

  const [createName, setCreateName] = useState('')
  const [createIn, setCreateIn] = useState<HostPath | null>(null)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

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
    // A computer that dropped out while chosen isn't kept into a new opening.
    if (hostKey !== null && !hosts.some((candidate) => candidate.key === hostKey)) {
      setHostKey(null)
    }
    setStart(way)
    setTag(options.tag)
    setAddError(null)
    setCreateError(null)
    if (options.cloneUrl !== undefined && cloneJob.status !== 'cloning') {
      setUrl(options.cloneUrl)
      setCloneName('')
      setCloneJob({ status: 'idle' })
    }
    go(way)
  }

  /** Back from a sheet: to the chooser it came from, or out of the flow. */
  function back(from: AddProjectPage): void {
    if (from === 'clone' && cloneJob.status === 'lost') {
      leaveSettledClone()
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

  // Each host's home and default parent, read once a Clone or New repository sheet needs them.
  const needsPlaces = page === 'clone' || page === 'create'
  useEffect(() => {
    if (!needsPlaces || !host || places.has(host.key)) {
      return
    }
    let live = true
    setPlacesError(null)
    readHostPlaces(host).then(
      (read) => live && setPlaces((known) => new Map(known).set(host.key, read)),
      (error: unknown) => live && setPlacesError(messageOf(error))
    )
    return () => {
      live = false
    }
  }, [host, needsPlaces, places])

  const into = onHost(cloneInto) ?? hostPlaces?.defaultParent ?? null
  const parent = onHost(createIn) ?? hostPlaces?.defaultParent ?? null
  const trimmedUrl = url.trim()
  const trimmedCloneName = cloneName.trim()
  // The host derives the folder from the URL and says whether it is taken, as the desktop asks it.
  // Only while the Clone sheet shows: a closed sheet's check would load the host for nothing.
  const checking = page === 'clone' && cloneJob.status === 'idle'
  const cloneCheck = useCloneTargetCheck({
    target:
      checking && host && into && trimmedUrl
        ? { client: host.client, url: trimmedUrl, destination: into, folderName: trimmedCloneName }
        : null
  })

  async function addFolder(folder: HostFolder): Promise<void> {
    if (!host || adding) {
      return
    }
    setAdding(true)
    setAddError(null)
    try {
      // The button said which: a Git checkout, or a plain folder (no worktrees or source control).
      const repo = await addHostProject(
        host.client,
        folder.path,
        folder.isGitRepo ? 'git' : 'folder'
      )
      close()
      onAddedRef.current(repo, host, tag, true)
    } catch (error) {
      setAddError(messageOf(error))
    } finally {
      setAdding(false)
    }
  }

  async function clone(): Promise<void> {
    if (!host || !into || cloneCheck?.status !== 'checked' || cloneCheck.check.status !== 'free') {
      return
    }
    await runClone(host, cloneCheck.check.folderName, {
      url: trimmedUrl,
      destination: into,
      ...(trimmedCloneName ? { folderName: trimmedCloneName } : {})
    })
  }

  // A failed or lost clone starts over once left or edited; a running one keeps its state.
  function leaveSettledClone(): void {
    if (cloneJob.status === 'failed' || cloneJob.status === 'lost') {
      setCloneJob({ status: 'idle' })
    }
  }

  async function retryClone(): Promise<void> {
    if (cloneJob.status === 'failed') {
      await runClone(cloneJob.retry.host, cloneJob.name, cloneJob.retry.target)
    }
  }

  async function runClone(cloneHost: ProjectAdmissionHost, name: string, target: CloneTarget) {
    const cloneTag = tag
    const startedIn = opening.current
    setCloneJob({ status: 'cloning', name, startedAt: cloneStartTime() })
    try {
      const repo = await cloneHostProject(cloneHost.client, target)
      setCloneJob({ status: 'idle' })
      setUrl('')
      setCloneName('')
      const current = startedIn === opening.current
      if (current) {
        close()
      }
      onAddedRef.current(repo, cloneHost, cloneTag, current)
    } catch (error) {
      // Git may still be writing there, so Retry would only find the folder taken.
      setCloneJob(
        isRpcDeliveryUnknown(error)
          ? { status: 'lost', name }
          : { status: 'failed', name, error: messageOf(error), retry: { host: cloneHost, target } }
      )
    }
  }

  async function create(): Promise<void> {
    const name = createName.trim()
    if (!host || !parent || !name || creating) {
      return
    }
    setCreating(true)
    setCreateError(null)
    try {
      const repo = await createHostProject(host.client, parent, name)
      setCreateName('')
      close()
      onAddedRef.current(repo, host, tag, true)
    } catch (error) {
      setCreateError(messageOf(error))
    } finally {
      setCreating(false)
    }
  }

  function pickParent(folder: HostFolder): void {
    if (!host) {
      return
    }
    if (page === 'cloneInto') {
      setCloneInto({ hostKey: host.key, path: folder.path })
      leaveSettledClone()
      go('clone')
    } else {
      setCreateIn({ hostKey: host.key, path: folder.path })
      go('create')
    }
  }

  function chooseHost(key: string): void {
    if (key === host?.key) {
      return
    }
    setHostKey(key)
    setAddError(null)
  }

  const clonePath =
    into && cloneCheck?.status === 'checked' && hostPlaces
      ? joinHostBrowsePath(into, cloneCheck.check.folderName, hostPlaces.pathFlavor)
      : null
  const createPath =
    parent && createName.trim() && hostPlaces
      ? joinHostBrowsePath(parent, createName.trim(), hostPlaces.pathFlavor)
      : null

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
    host,
    chooseHost,
    hostPlaces,
    placesError,
    folder: { adding, addError, addFolder },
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
      retry: retryClone
    },
    createForm: {
      name: createName,
      setName: (value: string) => {
        setCreateName(value)
        setCreateError(null)
      },
      parent,
      path: createPath,
      creating,
      error: createError,
      create
    },
    pickParent
  }
}

export type AddProjectFlow<Tag = undefined> = ReturnType<typeof useAddProjectFlow<Tag>>
