import type { Reply } from './protocol'
import { mutation } from './task-mutation.ts'
import type { OrcaWorkerApi } from 'orca/worker'
import { callCnb, readTasks, Rejected } from './task-api.ts'
import { Notice } from './cnb.ts'

export function registerTasks(
  orca: OrcaWorkerApi,
  reply: <T>(fn: () => Promise<T>) => Promise<Reply<T>>,
  digest: (parts: string[]) => Promise<string>
) {
  const locks = new Set<string>()
  orca.panels.handle('nativeTasks', (q, { signal }) =>
    reply(async () => {
      const repo = await orca.storage.get('repo')
      if (!repo || repo !== q.repo) {
        throw new Notice('仓库已变更。请刷新并重新核对。')
      }
      const protection = await orca.host.call('secrets.protection')
      const token = protection.status === 'os-keyring' ? await orca.secrets.get('token') : null
      if (q.mode === 'scopes') {
        return {
          scopes: token
            ? (await callCnb('user/token/introspect', token, signal, 'token/introspect')).scopes
            : []
        }
      }
      if (q.mode === 'read') {
        return readTasks(q, token, signal)
      }
      const plan = mutation(q)
      const fingerprint = await digest([repo, plan.path, plan.method, JSON.stringify(plan.body)])
      if (q.mode === 'preview') {
        return {
          preview: `${plan.method} /${plan.path}\n${JSON.stringify(plan.body, null, 2)}`,
          stamp: fingerprint
        }
      }
      if (
        (q.mode !== 'confirm' && q.mode !== 'releasePending') ||
        q.stamp !== fingerprint ||
        !/^[-a-f0-9]{36}$/.test(q.requestId)
      ) {
        throw new Notice('预览已更改，请重新确认。')
      }
      const pending = `pending.${fingerprint}`,
        receipt = `sent.${q.requestId}`
      if (locks.has(pending)) {
        throw new Notice('同一请求正在提交。')
      }
      locks.add(pending)
      try {
        const stored = await orca.storage.get(pending)
        const pendingId = stored === true ? 'legacy' : typeof stored === 'string' ? stored : null
        if (q.mode === 'releasePending') {
          if (signal.aborted || (pendingId && pendingId !== q.pendingId)) {
            throw new Notice('待核对请求已变更。请重新预览。')
          }
          if (pendingId) {
            await orca.storage.delete(pending)
          }
          return {}
        }
        if (await orca.storage.get(receipt)) {
          return { message: '已提交，请刷新查看。' }
        }
        if (pendingId) {
          if (
            token &&
            plan.method === 'PATCH' &&
            ['close', 'reopen', 'edit', 'editComment'].includes(q.action)
          ) {
            const scope =
              q.action === 'editComment'
                ? 'repo-notes:r'
                : q.kind === 'issues'
                  ? 'repo-issue:r'
                  : 'repo-pr:r'
            const current: unknown = await callCnb(plan.path, token, signal, scope).catch(
              () => null
            )
            if (
              current &&
              typeof current === 'object' &&
              Object.entries(plan.body).every(
                ([key, expected]) => Reflect.get(current, key) === expected
              )
            ) {
              await orca.storage.set(receipt, true)
              await orca.storage.delete(pending)
              return { message: '已在 CNB 核对到预期结果。未重复提交。' }
            }
          }
          return { pendingId }
        }
        if (!token) {
          throw new Notice(`请先在 CNB 插件保存具有 ${plan.scope} 权限的令牌。`)
        }
        if (signal.aborted) {
          throw new Notice('提交已取消。请重新预览后确认。')
        }
        await orca.storage.set(pending, q.requestId)
        try {
          const result = await callCnb(plan.path, token, signal, plan.scope, plan.method, plan.body)
          if (q.action === 'merge' && result?.merged !== true) {
            throw new Rejected('CNB 未确认合并，请查看检查和评审状态。')
          }
          await orca.storage.set(receipt, true)
          await orca.storage.delete(pending)
          return { message: `CNB 已确认${result?.number ? ` #${result.number}` : ''}。` }
        } catch (error) {
          if (error instanceof Rejected) {
            await orca.storage.delete(pending)
            throw error
          }
          return { pendingId: q.requestId }
        }
      } finally {
        locks.delete(pending)
      }
    })
  )
}
