import { atom, Button, plugin, read, Row, set, Text } from 'orca'
import type { OpenWorktreeResult } from './protocol'

const outcome = atom<{ id: string; result: OpenWorktreeResult } | null>(null)

/** `reveal` also shows the workspace's diff and PR checks in Source Control. */
export async function openWorktree(
  id: string,
  reveal?: boolean,
  workspaceId?: string
): Promise<OpenWorktreeResult> {
  set(outcome, null)
  let result: OpenWorktreeResult
  try {
    result = await plugin.request('open-worktree', { id, workspaceId, reveal })
  } catch {
    result = { status: 'failed' }
  }
  set(outcome, { id, result })
  return result
}

export function WorktreeButton({ id, reveal }: { id: string; reveal?: boolean }) {
  const current = read(outcome)
  const result = current?.id === id ? current.result : null
  return (
    <Row wrap gap="xs" justify="start">
      <Button variant="ghost" onPress={() => void openWorktree(id, reveal)}>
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
              onPress={() => void openWorktree(id, reveal, choice.workspaceId)}
            >
              {choice.label}
            </Button>
          ))
        : null}
    </Row>
  )
}
