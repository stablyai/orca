import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { relative, sep } from 'node:path'
import { inlineRestriction } from './source-access'
import { readDocument, saveSource } from './source-save'
import type { OrcaWorkerApi } from 'orca/worker'
import { discover, inside } from './discovery'
import type { Location, OpenResult, Preview, SaveRequest, SaveResult, Selection } from './protocol'

// Legacy workspace IDs can contain host paths that Orca omits from frame events.
function workspaceKey(id: string) {
  return createHash('sha256').update(id).digest('hex')
}

const incompleteList =
  'Orca could not verify the complete workspace list. Open this file in its workspace to edit it.'

export default function activate(orca: OrcaWorkerApi) {
  const saving = new Map<string, Promise<Preview>>()
  async function workspaceLocations(input: Location) {
    const { workspaces, truncated } = await orca.host.call('workspace.list')
    const local = workspaces.filter(
      (ws) =>
        (!ws.hostId || ws.hostId === 'local') && !/^\\\\(?:wsl\$|wsl\.localhost)\\/i.test(ws.path)
    )
    const workspace = local.find((row) => workspaceKey(row.id) === input.workspaceKey)
    if (!workspace) {
      throw new Error('Select a local workspace to inspect its files.')
    }
    const root = await realpath(workspace.path)
    const loadOthers = async () => {
      const results = await Promise.allSettled(
        local
          .filter((ws) => ws.id !== workspace.id)
          .map(async (ws) => ({ workspace: ws, root: await realpath(ws.path) }))
      )
      const roots = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      )
      const unresolved = results.some(
        (result) =>
          result.status === 'rejected' && !['ENOENT', 'ENOTDIR'].includes(result.reason?.code)
      )
      return {
        roots: roots.sort((a, b) => b.root.length - a.root.length),
        incomplete: truncated || unresolved
      }
    }
    let others: ReturnType<typeof loadOthers> | undefined
    const ownership = async (target: string) => {
      if (inside(root, target)) {
        return { owner: { workspace, root }, incomplete: false }
      }
      others ??= loadOthers()
      const { roots, incomplete } = await others
      return { owner: roots.find((row) => inside(row.root, target)), incomplete }
    }
    return { workspace, root, ownership }
  }
  async function workspaceSources(input: Location) {
    const { workspace, root, ownership } = await workspaceLocations(input)
    const catalog = await discover(root, homedir(), async (path) =>
      Boolean((await ownership(path)).owner)
    )
    return { workspace, ownership, catalog }
  }
  async function select(input: Selection) {
    const { workspace, ownership, catalog } = await workspaceSources(input)
    const file = catalog.sources.find((s) => s.entry === input.entry && s.target === input.target)
    if (!file) {
      throw new Error('This source moved. Refresh the panel before continuing.')
    }
    return { workspace, target: file.target, ...(await ownership(file.target)) }
  }
  orca.panels.handle('context.current', async () => {
    const context = await orca.host.call('workspace.readContext')
    return context?.workspaceId ? workspaceKey(context.workspaceId) : null
  })
  orca.panels.handle('context.scan', async (input) => {
    return (await workspaceSources(input)).catalog
  })
  orca.panels.handle('context.open', async (input): Promise<OpenResult> => {
    let selected = await select(input)
    while (saving.has(selected.target)) {
      await saving.get(selected.target)?.catch(() => undefined)
      selected = await select(input)
    }
    const { target, workspace, owner, incomplete } = selected
    if (!owner) {
      const { text, digest, info } = await readDocument(target)
      const readOnlyReason = incomplete ? incompleteList : await inlineRestriction(target, info)
      return { kind: 'inline', text, digest, readOnlyReason }
    }
    const path = relative(owner.root, target)
    // editor.open splits the relative path and strips trailing separators from the root.
    if (sep === '/' && (path.includes('\\') || /\\\/*$/.test(owner.workspace.path))) {
      throw new Error('Orca cannot open a path containing a literal backslash. Rename it first.')
    }
    await orca.host.call('editor.open', {
      workspaceId: owner.workspace.id,
      path: path.split(sep).join('/')
    })
    if (!input.hasDraft && owner.workspace.id !== workspace.id) {
      await orca.host.call('workspace.open', { workspaceId: owner.workspace.id })
    }
    return { kind: 'tab' }
  })
  async function save(input: SaveRequest, signal: AbortSignal) {
    signal.throwIfAborted()
    const selected = await select(input)
    const { target } = selected
    const requireInline = ({
      owner,
      incomplete
    }: Pick<typeof selected, 'owner' | 'incomplete'>) => {
      if (owner) {
        throw new Error(
          'This file now belongs to an Orca workspace. Copy your draft into its editor tab.'
        )
      }
      if (incomplete) {
        throw new Error(incompleteList)
      }
    }
    requireInline(selected)
    if (saving.has(target)) {
      throw new Error('Another save is in progress.')
    }
    const checkOwnership = async () => {
      const current = await workspaceLocations(input)
      requireInline(await current.ownership(target))
    }
    const pending = saveSource({ ...input, target }, checkOwnership, signal)
    saving.set(target, pending)
    try {
      return await pending
    } finally {
      saving.delete(target)
    }
  }
  orca.panels.handle('context.save', async (input, { signal, panel }) => {
    const { workspaceKey, target, saveId } = input
    function report(result: SaveResult) {
      // The host can drop the reply before cancellation reaches this worker.
      try {
        orca.panels.post(
          'context.saveFinished',
          { workspaceKey, target, saveId, result },
          { panel: panel.id }
        )
      } catch {
        // A disconnected panel must not change the outcome of a committed save.
      }
    }
    try {
      const saved = await save(input, signal)
      report(saved)
      return saved
    } catch (error) {
      report({ error: error instanceof Error ? error.message : String(error) })
      throw error
    }
  })
}
