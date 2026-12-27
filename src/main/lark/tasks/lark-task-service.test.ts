import { expect, it } from 'vitest'
import { larkListGuid } from '#shared/work-items/lark-links'
import { requestLarkTasks } from './lark-task-service'

const list = '11111111-1111-4111-8111-111111111111'
const task = '22222222-2222-4222-8222-222222222222'
const row = { guid: task, task_id: 't25', summary: 'Review', completed_at: '0' }

it('does not bind a task, foreign URL or ambiguous link as the destination for new tasks', () => {
  const url = `https://applink.feishu.cn/client/todo/task_list?guid=${list}`
  expect(larkListGuid(url)).toBe(list)
  expect(larkListGuid(url.replace('task_list', 'detail'))).toBeNull()
  expect(larkListGuid(url.replace('feishu.cn', 'feishu.cn.example.org'))).toBeNull()
  expect(larkListGuid(`${url}&guid=${task}`)).toBeNull()
})

it('keeps the task GUID distinct from its display number and drops untrusted detail links', async () => {
  const detail = (url: string) =>
    requestLarkTasks({ op: 'detail', task }, async () => ({
      ok: true,
      identity: 'user',
      data: { task: { ...row, url } }
    }))
  const url = `https://applink.feishu.cn/client/todo/detail?guid=${task}&suite_entity_num=t25`
  expect(await detail(url)).toMatchObject({
    ok: true,
    data: { guid: task, number: 't25', completed: false, url }
  })
  expect(await detail(url.replace(task, list))).toMatchObject({
    ok: true,
    data: { url: undefined }
  })
  expect(await detail('file:///tmp/local')).toMatchObject({ ok: true, data: { url: undefined } })
})

it('rejects bot data and incomplete or looping pages instead of showing a partial task list', async () => {
  const read = (identity: string, page_token?: string) =>
    requestLarkTasks({ op: 'tasks', list, completed: false, cursor: 'previous' }, async () => ({
      ok: true,
      identity,
      data: { items: [row], has_more: true, page_token }
    }))
  expect(await read('bot', 'next')).toEqual({ ok: false, errorCode: 'failed' })
  expect(await read('user')).toEqual({ ok: false, errorCode: 'failed' })
  expect(await read('user', 'previous')).toEqual({ ok: false, errorCode: 'failed' })
  expect(await read('user', 'next')).toMatchObject({
    ok: true,
    data: { cursor: 'next', items: [{ title: 'Review' }] }
  })
})

it('blocks completion when the CLI session changed after opening the task', async () => {
  const reply = await requestLarkTasks(
    { op: 'complete', task, account: 'previous-account', completed: true },
    async (args) => {
      if (args[0] === 'auth') {
        return { appId: 'app', identities: { user: { status: 'ready', openId: 'new-user' } } }
      }
      throw new Error('Unexpected task mutation')
    }
  )
  expect(reply).toEqual({ ok: false, errorCode: 'login' })
})
