import { TokenSettings } from './token-settings'
import { LinkedWorkspacePanel } from './linked-workspace-panel'
import {
  atom,
  read,
  set,
  plugin,
  host,
  Stack,
  Row,
  Text,
  Button,
  Heading,
  List,
  ListItem,
  Input,
  Select,
  Card,
  EmptyState,
  Spinner,
  Callout
} from 'orca'
import type { Filter, Issue, Page, Project, Plan, Reply, Target } from './protocol'

const repo = atom(''),
  draft = atom(''),
  busy = atom(''),
  error = atom('')
const settings = atom(true),
  protectedStore = atom(false),
  hasToken = atom(false)
const passwordKey = atom(0)
let password = '' // Uncontrolled password field. Never put its value in a rendered or persisted atom.
const context = atom<{ repo: string; number: string; url: string } | null | undefined>(undefined)
const filter = atom<Filter>('open'),
  page = atom(1),
  result = atom<Page | null>(null)
const issue = atom<Issue | null>(null),
  projects = atom<Project[] | null>(null),
  truncated = atom(false)
const selected = atom(''),
  preview = atom<Plan | null>(null)
function clearPassword() {
  password = ''
  set(passwordKey, read(passwordKey) + 1)
}
function resetSelection() {
  set(issue, null)
  set(projects, null)
  set(selected, '')
  set(preview, null)
}
function value<T>(reply: Reply<T>): T {
  if (!reply.ok) {
    throw new UserMessage(reply.message)
  }
  return reply.value
}
class UserMessage extends Error {}
async function run(label: string, work: () => Promise<void>) {
  if (read(busy)) {
    return
  }
  set(busy, label)
  set(error, '')
  try {
    await work()
  } catch (e) {
    set(
      error,
      e instanceof UserMessage
        ? e.message
        : 'Orca 未返回结果。请核对授权后重试；创建结果可通过重新预览查看。'
    )
  } finally {
    set(busy, '')
  }
}
async function load(n = 1) {
  resetSelection()
  set(page, n)
  set(result, null)
  set(
    result,
    value(
      await plugin.request('issues', {
        repo: read(repo),
        filter: read(filter),
        page: n
      })
    )
  )
}
async function initialize() {
  const config = value(await plugin.request('config'))
  set(repo, config.repo)
  set(draft, config.repo)
  set(protectedStore, config.protected)
  set(hasToken, config.hasToken)
  set(settings, !config.repo)
  if (config.repo) {
    await load()
  }
}
export function setup() {
  password = ''
  void run('读取配置', initialize)
  return () => {
    password = ''
  }
}
async function save() {
  if (password.trim()) {
    await keepToken()
  }
  const normalized = value(await plugin.request('configure', { repo: read(draft) }))
  set(repo, normalized)
  set(draft, normalized)
  set(result, null)
  resetSelection()
  set(settings, false)
  await load()
}
async function keepToken() {
  try {
    if (!password.trim()) {
      throw new UserMessage('请先输入令牌。')
    }
    if ((await host.call('secrets.protection')).status !== 'os-keyring') {
      set(protectedStore, false)
      throw new UserMessage('系统密钥环不可用，令牌未保存。')
    }
    await host.call('secrets.set', { key: 'token', value: password.trim() })
    set(hasToken, true)
  } finally {
    clearPassword()
  }
}
async function listProjects() {
  const data = value(await plugin.request('projects'))
  set(projects, data.projects)
  set(truncated, data.truncated)
  set(selected, '')
  set(preview, null)
}
function target(): Target {
  const project = read(projects)?.[Number(read(selected))],
    i = read(issue)
  if (!read(selected) || !i || !project) {
    throw new UserMessage('请先选择一个 Git 项目。')
  }
  return {
    repo: read(repo),
    number: i.number,
    projectId: project.id,
    hostId: project.hostId
  }
}
async function confirm() {
  const p = read(preview)
  if (p?.status !== 'ready') {
    return
  }
  set(preview, null)
  set(
    preview,
    value(
      await plugin.request('create', { ...target(), confirmedName: p.name }, { timeoutMs: 120000 })
    )
  )
}
async function openOriginal(url: string) {
  const answer = await host.call('shell.openExternal', { url })
  if (!answer.opened) {
    set(error, '原文未打开。可复制下方的 CNB 链接。')
  }
}
export default function Panel() {
  const waiting = !!read(busy),
    configuring = read(settings),
    data = read(result),
    i = read(issue),
    choices = read(projects),
    plan = read(preview)
  return (
    <Stack gap="md">
      <Row justify="between" wrap>
        <Heading>CNB 任务</Heading>
        <Button
          disabled={waiting}
          onPress={() => {
            clearPassword()
            set(settings, !configuring)
            set(error, '')
          }}
        >
          {configuring ? '返回列表' : '配置'}
        </Button>
      </Row>
      <Button
        disabled={waiting}
        onPress={() =>
          run('读取工作区关联', async () => {
            set(context, value(await plugin.request('context')))
          })
        }
      >
        查询当前工作区事项
      </Button>
      <LinkedWorkspacePanel
        context={read(context)}
        waiting={waiting}
        open={(url) => run('打开原文', () => openOriginal(url))}
      />
      {waiting && <Spinner label={read(busy)} />}
      {read(error) && (
        <Callout tone="danger" title="操作提示">
          <Text>{read(error)}</Text>
        </Callout>
      )}
      {configuring ? (
        <Stack gap="md">
          <Input
            label="CNB 仓库"
            placeholder="组织/子组织/仓库"
            value={read(draft)}
            disabled={waiting}
            onChange={(v) => set(draft, v)}
          />
          <TokenSettings
            protectedStore={read(protectedStore)}
            hasToken={read(hasToken)}
            passwordKey={read(passwordKey)}
            waiting={waiting}
            changePassword={(v) => {
              password = v
            }}
            save={() => run('保存令牌', keepToken)}
            remove={() =>
              run('移除令牌', async () => {
                await host.call('secrets.delete', { key: 'token' })
                set(hasToken, false)
                clearPassword()
              })
            }
          />
          <Button
            variant="solid"
            disabled={waiting || !read(draft).trim()}
            onPress={() => run('读取 Issue', save)}
          >
            保存配置并浏览
          </Button>
        </Stack>
      ) : !read(repo) ? (
        <EmptyState title="尚未配置仓库" description="点击配置，填写 CNB 仓库路径。" />
      ) : (
        <Stack gap="md">
          <Text weight="semibold">{read(repo)}</Text>
          <Row wrap>
            <Select
              label="状态"
              value={read(filter)}
              disabled={waiting}
              options={[
                { value: 'open', label: '打开' },
                { value: 'closed', label: '关闭' },
                { value: 'all', label: '全部' }
              ]}
              onChange={(v) =>
                run('读取 Issue', async () => {
                  if (v !== 'open' && v !== 'closed' && v !== 'all') {
                    return
                  }
                  set(filter, v)
                  await load()
                })
              }
            />
            <Button
              icon="refresh"
              disabled={waiting}
              onPress={() => run('读取 Issue', () => load(read(page)))}
            >
              刷新
            </Button>
          </Row>
          {data &&
            (data.issues.length ? (
              <List label="Issue 列表">
                {data.issues.map((item) => (
                  <ListItem
                    key={item.number}
                    title={`#${item.number} ${item.title}`}
                    description={item.state === 'open' ? '打开' : '关闭'}
                    current={item.number === i?.number}
                    disabled={waiting}
                    onPress={() => {
                      resetSelection()
                      set(issue, item)
                      set(error, '')
                    }}
                  />
                ))}
              </List>
            ) : (
              <EmptyState title="本页没有 Issue" description="可切换状态、返回上一页或刷新。" />
            ))}
          <Row justify="between">
            <Button
              disabled={waiting || read(page) <= 1}
              onPress={() => run('读取 Issue', () => load(read(page) - 1))}
            >
              上一页
            </Button>
            <Text>{`第 ${read(page)} 页`}</Text>
            <Button
              disabled={waiting || !data?.more}
              onPress={() => run('读取 Issue', () => load(read(page) + 1))}
            >
              下一页
            </Button>
          </Row>
          {i && (
            <Card title={`#${i.number} ${i.title}`}>
              <Stack gap="sm">
                <Text>{i.url}</Text>
                <Row wrap>
                  <Button
                    disabled={waiting}
                    onPress={() => run('打开原文', () => openOriginal(i.url))}
                  >
                    打开 CNB 原文
                  </Button>
                  <Button disabled={waiting} onPress={() => run('读取项目', listProjects)}>
                    选择 Git 项目
                  </Button>
                </Row>
                {choices &&
                  (choices.length ? (
                    <Select
                      label="Orca Git 项目"
                      value={read(selected) || 'none'}
                      disabled={waiting}
                      options={[
                        { value: 'none', label: '请选择项目' },
                        ...choices.map((p, index) => ({
                          value: String(index),
                          label: `${p.name} · ${p.hostId} · ${p.path}`
                        }))
                      ]}
                      onChange={(id) =>
                        run('读取预览', async () => {
                          set(selected, id === 'none' ? '' : id)
                          set(preview, null)
                          if (id !== 'none') {
                            set(preview, value(await plugin.request('preview', target())))
                          }
                        })
                      }
                    />
                  ) : (
                    <Text>没有已登记的 Git 项目。请在 Orca 添加项目后重新选择。</Text>
                  ))}
                {choices && read(truncated) && <Text>宿主只返回了部分项目。</Text>}
                {plan && (
                  <Card title="工作区预览">
                    <Stack gap="sm">
                      <Text>{`${plan.project.name} · ${plan.project.hostId} · ${plan.project.path}`}</Text>
                      <Text>{`工作区名：${plan.name}`}</Text>
                      {plan.status === 'ready' ? (
                        <Button
                          variant="solid"
                          disabled={waiting}
                          onPress={() => run('创建工作区', confirm)}
                        >
                          确认创建工作区
                        </Button>
                      ) : (
                        <Text tone={plan.status === 'pending' ? 'warning' : 'success'}>
                          {plan.status === 'pending'
                            ? '创建结果待核对。请在 Orca 项目下查找此工作区。'
                            : `已创建工作区：${plan.workspaceId}`}
                        </Text>
                      )}
                    </Stack>
                  </Card>
                )}
              </Stack>
            </Card>
          )}
        </Stack>
      )}
    </Stack>
  )
}
