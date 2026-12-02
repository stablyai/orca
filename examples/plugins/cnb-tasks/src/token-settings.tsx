import { Card, Stack, Text, Row, Input, Button } from 'orca'
export function TokenSettings({
  protectedStore,
  hasToken,
  passwordKey,
  waiting,
  changePassword,
  save,
  remove
}: {
  protectedStore: boolean
  hasToken: boolean
  passwordKey: number
  waiting: boolean
  changePassword: (value: string) => void
  save: () => void
  remove: () => void
}) {
  return (
    <Card title="访问令牌">
      <Stack gap="sm">
        <Text>
          {!protectedStore
            ? '系统密钥环不可用，无法保存令牌。'
            : hasToken
              ? '已保存令牌，可替换或移除。'
              : '议题读取需 repo-issue:r，PR 读取需 repo-pr:r。按任务所需授予其他权限。'}
        </Text>
        {protectedStore && (
          <Input
            key={String(passwordKey)}
            type="password"
            label="新令牌"
            disabled={waiting}
            maxLength={4096}
            onChange={(v) => {
              changePassword(v)
            }}
          />
        )}
        <Row wrap>
          <Button disabled={waiting || !protectedStore} onPress={save}>
            保存令牌
          </Button>
          {hasToken && (
            <Button disabled={waiting} onPress={remove}>
              移除令牌
            </Button>
          )}
        </Row>
      </Stack>
    </Card>
  )
}
