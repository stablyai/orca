import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, open, realpath, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import type { HostMethods } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import { discover, inside } from './discovery'
import type { Location, OpenResult, Selection } from './protocol'

const maxBytes = 128 * 1024

async function readDocument(target: string) {
  const handle = await open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK
  )
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes) {
      throw new Error('Preview supports Markdown files up to 128 KiB.')
    }
    const data = await handle.readFile()
    if (data.length > maxBytes || data.includes(0)) {
      throw new Error('This file is outside the editable text limit.')
    }
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
    return { text, digest: createHash('sha256').update(data).digest('hex'), mode: info.mode }
  } finally {
    await handle.close()
  }
}

type Workspace = HostMethods['workspace.list']['result']['workspaces'][number]

// Legacy workspace IDs can contain host paths that Orca omits from frame events.
function workspaceKey(id: string) {
  return createHash('sha256').update(id).digest('hex')
}

async function editorOwner(target: string, current: Workspace, workspaces: Workspace[]) {
  const root = await realpath(current.path)
  if (inside(root, target)) {
    return { workspace: current, root }
  }
  const others = await Promise.all(
    workspaces
      .filter((ws) => ws.id !== current.id)
      .map(async (workspace) => {
        const root = await realpath(workspace.path).catch(() => null)
        return root && inside(root, target) ? { workspace, root } : null
      })
  )
  return others.filter((owner) => owner !== null).sort((a, b) => b.root.length - a.root.length)[0]
}

export default function activate(orca: OrcaWorkerApi) {
  const saving = new Set<string>()
  async function location(input: Location) {
    const { workspaces } = await orca.host.call('workspace.list')
    const local = workspaces.filter(
      (ws) =>
        (!ws.hostId || ws.hostId === 'local') && !/^\\\\(?:wsl\$|wsl\.localhost)\\/i.test(ws.path)
    )
    const workspace = local.find((row) => workspaceKey(row.id) === input.workspaceKey)
    if (!workspace) {
      throw new Error('Select a local workspace to inspect its files.')
    }
    return { workspace, local }
  }
  async function select(input: Selection) {
    const { workspace, local } = await location(input)
    const catalog = await discover(workspace.path, homedir())
    const file = catalog.sources.find((s) => s.entry === input.entry && s.target === input.target)
    if (!file) {
      throw new Error('This source moved. Refresh the panel before continuing.')
    }
    return { workspace, local, target: file.target }
  }
  orca.panels.handle('context.current', async () => {
    const context = await orca.host.call('workspace.readContext')
    return context?.workspaceId ? workspaceKey(context.workspaceId) : null
  })
  orca.panels.handle('context.scan', async (input) => {
    const { workspace } = await location(input)
    return discover(workspace.path, homedir())
  })
  orca.panels.handle('context.open', async (input): Promise<OpenResult> => {
    const { target, workspace, local } = await select(input)
    const owner = await editorOwner(target, workspace, local)
    if (!owner) {
      const { text, digest } = await readDocument(target)
      return { kind: 'inline', text, digest }
    }
    await orca.host.call('editor.open', {
      workspaceId: owner.workspace.id,
      path: relative(owner.root, target).split(sep).join('/')
    })
    if (owner.workspace.id !== workspace.id) {
      await orca.host.call('workspace.open', { workspaceId: owner.workspace.id })
    }
    return { kind: 'tab' }
  })
  orca.panels.handle('context.save', async (input) => {
    if (typeof input.text !== 'string' || Buffer.byteLength(input.text) > maxBytes) {
      throw new Error('Edits must fit within 128 KiB.')
    }
    const { target } = await select(input)
    if (saving.has(target)) {
      throw new Error('Another save is in progress.')
    }
    saving.add(target)
    const temp = join(dirname(target), `.context-${randomUUID()}.tmp`)
    try {
      await access(target, constants.W_OK)
      const original = await readDocument(target)
      if (original.digest !== input.digest) {
        throw new Error('The source changed on disk. Copy your draft and reload before saving.')
      }
      if ((await stat(target)).nlink > 1) {
        throw new Error('Use the source editor to edit a hard-linked file.')
      }
      const handle = await open(temp, 'wx', 0o600)
      try {
        await handle.writeFile(input.text, 'utf8')
        await handle.chmod(original.mode & 0o777)
        await handle.sync()
      } finally {
        await handle.close()
      }
      if (
        (await realpath(input.entry)) !== target ||
        (await readDocument(target)).digest !== input.digest
      ) {
        throw new Error('Source changed during save. Reload before saving.')
      }
      await rename(temp, target)
      return {
        text: input.text,
        digest: createHash('sha256').update(input.text).digest('hex')
      }
    } finally {
      saving.delete(target)
      await rm(temp, { force: true })
    }
  })
}
