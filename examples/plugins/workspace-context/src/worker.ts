import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { relative, sep } from 'node:path'
import { inlineRestriction } from './source-access'
import { readDocument, saveSource } from './source-save'
import type { OrcaWorkerApi } from 'orca/worker'
import { discover, inside } from './discovery'
import type { Location, OpenResult, Selection } from './protocol'

// Legacy workspace IDs can contain host paths that Orca omits from frame events.
function workspaceKey(id: string) {
  return createHash('sha256').update(id).digest('hex')
}

const incompleteList =
  'Orca returned only part of the workspace list. Open this file in its workspace to edit it.'

export default function activate(orca: OrcaWorkerApi) {
  const saving = new Set<string>()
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
      const others = await Promise.all(
        local
          .filter((ws) => ws.id !== workspace.id)
          .map(async (ws) => {
            const path = await realpath(ws.path).catch(() => null)
            return path ? { workspace: ws, root: path } : null
          })
      )
      return others.filter((item) => item !== null).sort((a, b) => b.root.length - a.root.length)
    }
    let others: ReturnType<typeof loadOthers> | undefined
    const ownerOf = async (target: string) => {
      if (inside(root, target)) {
        return { workspace, root }
      }
      others ??= loadOthers()
      return (await others).find((row) => inside(row.root, target))
    }
    return { workspace, root, ownerOf, truncated }
  }
  async function workspaceSources(input: Location) {
    const { workspace, root, ownerOf, truncated } = await workspaceLocations(input)
    const catalog = await discover(root, homedir(), async (path) => Boolean(await ownerOf(path)))
    return { workspace, ownerOf, catalog, truncated }
  }
  async function select(input: Selection) {
    const { workspace, ownerOf, catalog, truncated } = await workspaceSources(input)
    const file = catalog.sources.find((s) => s.entry === input.entry && s.target === input.target)
    if (!file) {
      throw new Error('This source moved. Refresh the panel before continuing.')
    }
    return { workspace, owner: await ownerOf(file.target), target: file.target, truncated }
  }
  orca.panels.handle('context.current', async () => {
    const context = await orca.host.call('workspace.readContext')
    return context?.workspaceId ? workspaceKey(context.workspaceId) : null
  })
  orca.panels.handle('context.scan', async (input) => {
    return (await workspaceSources(input)).catalog
  })
  orca.panels.handle('context.open', async (input): Promise<OpenResult> => {
    if (saving.has(input.target)) {
      throw new Error('This file is being saved. Reopen it when the save finishes.')
    }
    const { target, workspace, owner, truncated } = await select(input)
    if (!owner) {
      const { text, digest, info } = await readDocument(target)
      const readOnlyReason = truncated ? incompleteList : await inlineRestriction(target, info)
      return { kind: 'inline', text, digest, readOnlyReason }
    }
    await orca.host.call('editor.open', {
      workspaceId: owner.workspace.id,
      path: relative(owner.root, target).split(sep).join('/')
    })
    if (!input.hasDraft && owner.workspace.id !== workspace.id) {
      await orca.host.call('workspace.open', { workspaceId: owner.workspace.id })
    }
    return { kind: 'tab' }
  })
  orca.panels.handle('context.save', async (input) => {
    const { target, owner, truncated } = await select(input)
    const requireInline = (current: typeof owner, incomplete: boolean) => {
      if (current) {
        throw new Error(
          'This file now belongs to an Orca workspace. Copy your draft into its editor tab.'
        )
      }
      if (incomplete) {
        throw new Error(incompleteList)
      }
    }
    requireInline(owner, truncated)
    if (saving.has(target)) {
      throw new Error('Another save is in progress.')
    }
    saving.add(target)
    try {
      return await saveSource({ ...input, target }, async () => {
        const current = await workspaceLocations(input)
        requireInline(await current.ownerOf(target), current.truncated)
      })
    } finally {
      saving.delete(target)
    }
  })
}
