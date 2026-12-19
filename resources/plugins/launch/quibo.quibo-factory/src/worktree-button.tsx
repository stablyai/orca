import { atom, Button, plugin, read, Row, set, Text } from 'orca'
import type { OpenWorktreeResult } from './protocol'

const outcome = atom<{ id: string; result: OpenWorktreeResult } | null>(null)

async function open(id: string, workspaceId?: string): Promise<void> {
  set(outcome, null)
  try {
    const result = await plugin.request('open-worktree', { id, workspaceId })
    set(outcome, { id, result })
  } catch {
    set(outcome, { id, result: { status: 'failed' } })
  }
}

export function WorktreeButton({ id }: { id: string }) {
  const current = read(outcome)
  const result = current?.id === id ? current.result : null
  return (
    <Row wrap gap="xs" justify="start">
      <Button variant="ghost" onPress={() => void open(id)}>
        Open Worktree
      </Button>
      {result?.status === 'none' ? (
        <Text size="xs" muted>{`No workspace is named after ${id}`}</Text>
      ) : null}
      {result?.status === 'failed' ? (
        <Text size="xs" muted>
          Could not open the workspace
        </Text>
      ) : null}
      {result?.status === 'choose'
        ? result.choices.map((choice) => (
            <Button
              key={choice.workspaceId}
              variant="ghost"
              onPress={() => void open(id, choice.workspaceId)}
            >
              {choice.label}
            </Button>
          ))
        : null}
    </Row>
  )
}
