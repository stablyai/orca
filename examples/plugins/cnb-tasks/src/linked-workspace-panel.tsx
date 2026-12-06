import { Card, Stack, Text, Button } from 'orca'
export function LinkedWorkspacePanel({
  context,
  waiting,
  open
}: {
  context: { repo: string; number: string; url: string } | null | undefined
  waiting: boolean
  open: (url: string) => void
}) {
  return (
    <>
      {' '}
      {context === null && <Text muted>当前工作区没有关联的 CNB 事项。</Text>}
      {context && (
        <Card title="查询到的工作区事项">
          <Stack gap="sm">
            <Text>{`${context!.repo} #${context!.number}`}</Text>
            <Text>{context!.url}</Text>
            <Button disabled={waiting} onPress={() => open(context!.url)}>
              打开关联原文
            </Button>
          </Stack>
        </Card>
      )}
    </>
  )
}
