import {
  atom,
  Badge,
  Button,
  Heading,
  Input,
  plugin,
  read,
  Row,
  set,
  Stack,
  Text,
  type PanelContext
} from 'orca'

const command = atom('custom-acp.command', '')
const status = atom('custom-acp.status', '正在读取 Custom ACP 配置…')
const configured = atom('custom-acp.configured', false)
const draftRevision = atom('custom-acp.draft-revision', 0)

type CommandResult = { command: string | null }

function isCommandResult(value: unknown): value is CommandResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'command' in value &&
    (typeof value.command === 'string' || value.command === null)
  )
}

async function requestCommandResult(name: string, input: unknown): Promise<CommandResult> {
  const result: unknown = await plugin.request(name, input)
  if (!isCommandResult(result)) {
    throw new Error('Custom ACP returned an invalid command setting.')
  }
  return result
}

async function loadCommand(): Promise<void> {
  const revision = read(draftRevision)
  try {
    const result = await requestCommandResult('custom-acp.read', {})
    if (read(draftRevision) === revision) {
      set(command, result.command ?? '')
      set(configured, Boolean(result.command))
    }
    set(status, result.command ? '已读取当前命令。' : '尚未配置命令。')
  } catch (error) {
    set(status, error instanceof Error ? error.message : '读取配置失败。')
  }
}

async function saveCommand(): Promise<void> {
  const revision = read(draftRevision)
  const value = read(command).trim()
  if (!value) {
    set(status, '请输入 CLI 可执行文件路径。')
    return
  }
  set(status, '正在保存…')
  try {
    const result = await requestCommandResult('custom-acp.write', { command: value })
    if (read(draftRevision) === revision) {
      set(command, result.command ?? '')
      set(configured, Boolean(result.command))
    }
    set(status, '已保存。现在可在聊天中选择 Custom ACP。')
  } catch (error) {
    set(status, error instanceof Error ? error.message : '保存失败。')
  }
}

async function clearCommand(): Promise<void> {
  const revision = read(draftRevision)
  set(status, '正在清除…')
  try {
    await plugin.request('custom-acp.clear', {})
    if (read(draftRevision) === revision) {
      set(command, '')
      set(configured, false)
    }
    set(status, '已清除命令。')
  } catch (error) {
    set(status, error instanceof Error ? error.message : '清除失败。')
  }
}

export function setup(_ctx: PanelContext): void {
  void loadCommand()
}

export default function Panel() {
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Custom ACP</Heading>
        <Badge tone={read(configured) ? 'success' : 'neutral'}>
          {read(configured) ? '已配置' : '未配置'}
        </Badge>
      </Row>
      <Text muted>
        填写支持 ACP stdio 的 CLI 可执行文件路径。Orca 会继续使用内置 Custom ACP
        的模型发现、聊天、会话恢复和 Bot 集成功能。
      </Text>
      <Input
        label="CLI 可执行文件"
        placeholder="例如 /Users/leo/.local/bin/star"
        value={read(command)}
        onChange={(value) => {
          set(draftRevision, read(draftRevision) + 1)
          set(command, value)
        }}
      />
      <Row gap="sm">
        <Button onPress={() => void saveCommand()}>保存</Button>
        <Button variant="ghost" onPress={() => void clearCommand()}>
          清除
        </Button>
      </Row>
      <Text {...(read(configured) ? { tone: 'success' as const } : { muted: true })} size="sm">
        {read(status)}
      </Text>
      <Text muted size="xs">
        StarFactory 请填写 star 的可执行文件路径。内置启动逻辑会在需要时进入 ACP stdio 模式。
      </Text>
    </Stack>
  )
}
