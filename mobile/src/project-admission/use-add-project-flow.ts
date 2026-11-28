import { useEffect, useRef, useState } from 'react'
import { joinHostBrowsePath } from '../../../src/shared/file-access/host-browse-paths'
import type { MobileWorkspaceRepo } from '../new-workspace/creation/forms/new-worktree-modal-types'
import type { HostFolder } from '../host-folders/HostFolderBrowserPage'
import {
  addHostProject,
  readHostPlaces,
  type HostPlaces,
  checkHostCloneTarget,
  cloneHostProject,
  createHostProject,
  type CloneTargetCheck
} from './project-admission-operations'
import type { AddProjectWay } from './AddProjectChoices'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'

export type AddProjectPage = 'choose' | AddProjectWay | 'cloneInto' | 'createIn'

export type CloneJob =
  | { status: 'idle' }
  | { status: 'cloning'; name: string; startedAt: number }
  | { status: 'failed'; name: string; error: string }
  /** The reply never came (connection lost, or the wait ran out): the computer may still be cloning. */
  | { status: 'lost'; name: string }

/** A folder picked for one computer; it means nothing on another. */
type HostPath = { hostKey: string; path: string }

// One frame between sheets: they share the drawer host's one Modal, as New workspace's pickers do.
const PAGE_TRANSITION_MS = 16
const CLONE_CHECK_DEBOUNCE_MS = 400

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useAddProjectFlow<Tag = undefined>(args: {
  hosts: readonly ProjectAdmissionHost[]
  /** The project is on its host: pick it. Runs even after the sheets closed, for a clone left running.
   *  `tag` is what `open` was given when that add started, so a late clone answers its own opener. */
  onAdded: (repo: MobileWorkspaceRepo, host: ProjectAdmissionHost, tag: Tag | undefined) => void
  /** Back from the first sheet. */
  onExit: () => void
}) {
  const { hosts } = args
  // The newest onAdded: a clone settles minutes after the render that started it.
  const onAddedRef = useRef(args.onAdded)
  useEffect(() => {
    onAddedRef.current = args.onAdded
  })
  const [page, setPage] = useState<AddProjectPage | 'transition' | null>(null)
  const [start, setStart] = useState<AddProjectPage>('choose')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [tag, setTag] = useState<Tag | undefined>(undefined)
  const [hostKey, setHostKey] = useState<string | null>(null)
  // A chosen computer that drops out leaves none chosen: never quietly another, with its paths.
  const host =
    hostKey === null
      ? (hosts[0] ?? null)
      : (hosts.find((candidate) => candidate.key === hostKey) ?? null)
  const onHost = (picked: HostPath | null) =>
    picked && host && picked.hostKey === host.key ? picked.path : null

  const [places, setPlaces] = useState<{ key: string; places: HostPlaces | null } | null>(null)
  const hostPlaces = places && host && places.key === host.key ? places.places : null
  const [placesError, setPlacesError] = useState<string | null>(null)

  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  const [url, setUrl] = useState('')
  const [cloneName, setCloneName] = useState('')
  const [cloneInto, setCloneInto] = useState<HostPath | null>(null)
  const [cloneCheck, setCloneCheck] = useState<
    | { status: 'checking' }
    | { status: 'checked'; check: CloneTargetCheck }
    | { status: 'error'; error: string }
    | null
  >(null)
  const [cloneJob, setCloneJob] = useState<CloneJob>({ status: 'idle' })

  const [createName, setCreateName] = useState('')
  const [createIn, setCreateIn] = useState<HostPath | null>(null)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current)
      }
    },
    []
  )

  function go(next: AddProjectPage | null): void {
    if (timer.current) {
      clearTimeout(timer.current)
    }
    setPage('transition')
    timer.current = setTimeout(() => {
      timer.current = null
      setPage(next)
    }, PAGE_TRANSITION_MS)
  }

  function open(way: AddProjectPage, options: { cloneUrl?: string; tag?: Tag } = {}): void {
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
    if (from === 'cloneInto') {
      go('clone')
    } else if (from === 'createIn') {
      go('create')
    } else if (from !== start && start === 'choose') {
      go('choose')
    } else {
      exit()
    }
  }

  function close(): void {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    setPage(null)
  }

  // Each host's home and default parent, read once a Clone or New repository sheet needs them.
  const needsPlaces = page === 'clone' || page === 'create'
  useEffect(() => {
    if (!needsPlaces || !host || (places && places.key === host.key)) {
      return
    }
    let live = true
    setPlacesError(null)
    readHostPlaces(host).then(
      (read) => live && setPlaces({ key: host.key, places: read }),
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
  useEffect(() => {
    if (!checking || !host || !into || !trimmedUrl) {
      return
    }
    let live = true
    setCloneCheck({ status: 'checking' })
    const wait = setTimeout(() => {
      checkHostCloneTarget(host.client, {
        url: trimmedUrl,
        destination: into,
        ...(trimmedCloneName ? { folderName: trimmedCloneName } : {})
      }).then(
        (check) => live && setCloneCheck({ status: 'checked', check }),
        (error: unknown) => live && setCloneCheck({ status: 'error', error: messageOf(error) })
      )
    }, CLONE_CHECK_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(wait)
    }
  }, [checking, host, into, trimmedCloneName, trimmedUrl])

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
      onAddedRef.current(repo, host, tag)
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
    const name = cloneCheck.check.folderName
    const cloneHost = host
    const cloneTag = tag
    setCloneJob({ status: 'cloning', name, startedAt: Date.now() })
    try {
      const repo = await cloneHostProject(cloneHost.client, {
        url: trimmedUrl,
        destination: into,
        ...(trimmedCloneName ? { folderName: trimmedCloneName } : {})
      })
      setCloneJob({ status: 'idle' })
      setUrl('')
      setCloneName('')
      close()
      onAddedRef.current(repo, cloneHost, cloneTag)
    } catch (error) {
      // Git may still be writing there, so Retry would only find the folder taken.
      setCloneJob(
        isRpcDeliveryUnknown(error)
          ? { status: 'lost', name }
          : { status: 'failed', name, error: messageOf(error) }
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
      onAddedRef.current(repo, host, tag)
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

  // A check for an emptied URL or another computer's folder isn't this form's.
  const shownCheck = checking && trimmedUrl && into ? cloneCheck : null
  const clonePath =
    into && shownCheck?.status === 'checked' && hostPlaces
      ? joinHostBrowsePath(into, shownCheck.check.folderName, hostPlaces.pathFlavor)
      : null
  const createPath =
    parent && createName.trim() && hostPlaces
      ? joinHostBrowsePath(parent, createName.trim(), hostPlaces.pathFlavor)
      : null

  /** Out of the flow from any sheet, as Back from the first one is. */
  function exit(): void {
    // A failed or lost clone's sheet starts over next time; a running one keeps its state.
    if (cloneJob.status === 'failed' || cloneJob.status === 'lost') {
      setCloneJob({ status: 'idle' })
    }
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
      setUrl,
      name: cloneName,
      setName: setCloneName,
      into,
      check: shownCheck,
      path: clonePath,
      job: cloneJob,
      clone,
      editUrl: () => setCloneJob({ status: 'idle' })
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
