import { Button, Card, Select, Stack, Text, atom, plugin, read, set } from 'orca'
import type { Plan, Reply, Target } from './protocol'

const recoverableWorkspaces = atom<{
  workspaces: { id: string; label: string }[]
  truncated: boolean
} | null>(null)
const selectedWorkspaceId = atom('')

export function resetWorkspaceRecovery() {
  set(recoverableWorkspaces, null)
  set(selectedWorkspaceId, '')
}

export function WorkspaceCreatePreview({
  plan,
  waiting,
  confirm,
  target,
  run,
  unwrap,
  onRecovered
}: {
  plan: Plan
  waiting: boolean
  confirm: () => Promise<void>
  target: () => Target
  run: (label: string, work: () => Promise<void>) => Promise<void>
  unwrap: <T>(reply: Reply<T>) => T
  onRecovered: (plan: Plan) => void
}) {
  const recovery = read(recoverableWorkspaces)
  const recoveryWorkspaceId = read(selectedWorkspaceId)
  const loadRecovery = () =>
    run('读取工作区', async () => {
      resetWorkspaceRecovery()
      set(recoverableWorkspaces, unwrap(await plugin.request('recoveryChoices', target())))
    })
  const confirmRecovery = () =>
    run('补建关联', async () => {
      onRecovered(
        unwrap(await plugin.request('recover', { ...target(), workspaceId: recoveryWorkspaceId }))
      )
      resetWorkspaceRecovery()
    })
  return (
    <Card title="工作区预览">
      <Stack gap="sm">
        <Text>{`${plan.project.name} · ${plan.project.hostId} · ${plan.project.path}`}</Text>
        <Text>{`工作区名：${plan.name}`}</Text>
        {plan.status === 'ready' ? (
          <Button variant="solid" disabled={waiting} onPress={confirm}>
            确认创建工作区
          </Button>
        ) : (
          <Text tone={plan.status === 'pending' ? 'warning' : 'success'}>
            {plan.status === 'pending'
              ? '创建结果待核对。请选择已确认的工作区完成关联。'
              : `已创建工作区：${plan.workspaceId}`}
          </Text>
        )}
        {plan.status === 'pending' && (
          <>
            <Button disabled={waiting} onPress={loadRecovery}>
              查找已有工作区
            </Button>
            {recovery && (
              <>
                <Select
                  label="已确认的工作区"
                  disabled={waiting}
                  value={recoveryWorkspaceId || 'none'}
                  options={[
                    { value: 'none', label: '请选择工作区' },
                    ...recovery.workspaces.map(({ id, label }) => ({
                      value: id,
                      label
                    }))
                  ]}
                  onChange={(id) => set(selectedWorkspaceId, id === 'none' ? '' : id)}
                />
                {recovery.truncated && <Text>宿主只返回了部分工作区。</Text>}
                <Button disabled={waiting || !recoveryWorkspaceId} onPress={confirmRecovery}>
                  确认关联所选工作区
                </Button>
              </>
            )}
          </>
        )}
      </Stack>
    </Card>
  )
}
