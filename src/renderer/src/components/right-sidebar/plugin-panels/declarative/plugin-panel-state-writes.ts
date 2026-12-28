import type {
  PluginPanelStateRequest,
  PluginPanelStateResult
} from '#shared/plugins/declarative/plugin-declarative-panel-state'

type Write = Extract<PluginPanelStateRequest, { op: 'write' }>
type Entry = Write['entries'][number]

function atomId(workspace: string | null, entry: Entry): string {
  return JSON.stringify([entry.scope === 'workspace' ? workspace : null, entry.scope, entry.key])
}

/** One live panel session. A later edit supersedes only the atoms it actually writes. */
export function createPanelStateWrites(
  sessionToken: string | null,
  write: (request: Write) => Promise<PluginPanelStateResult | undefined>,
  changed: () => void
) {
  const pending = new Map<string, Entry>()
  const failed = new Map<string, { workspace: string | null; entry: Entry }>()
  let retrying = false

  async function save(workspace: string | null, entries: Entry[]): Promise<void> {
    if (!sessionToken) {
      return
    }
    for (const entry of entries) {
      pending.set(atomId(workspace, entry), entry)
    }
    const result = await write({ op: 'write', sessionToken, workspace, entries }).catch(() => null)
    const hadFailure = failed.size > 0
    for (const entry of entries) {
      const id = atomId(workspace, entry)
      if (pending.get(id) !== entry) {
        continue
      }
      pending.delete(id)
      if (result?.ok) {
        failed.delete(id)
      } else {
        failed.set(id, { workspace, entry })
      }
    }
    const hasFailure = failed.size > 0
    if (hadFailure !== hasFailure) {
      changed()
    }
  }

  async function retry(): Promise<void> {
    if (retrying || !failed.size) {
      return
    }
    retrying = true
    changed()
    // New failures during a retry belong to the next attempt.
    const snapshot = [...failed]
    for (const [id, item] of snapshot) {
      if (!pending.has(id) && failed.get(id) === item) {
        await save(item.workspace, [item.entry])
      }
    }
    retrying = false
    changed()
  }

  return {
    save,
    retry,
    get failed() {
      return retrying || failed.size > 0
    },
    get retrying() {
      return retrying
    }
  }
}
