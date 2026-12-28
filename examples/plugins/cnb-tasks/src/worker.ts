import { registerTasks } from './task-handlers.ts'
import type { OrcaWorkerApi } from 'orca/worker'
import type { Plan, Project, Reply, Target } from './protocol.ts'
import { issueURL, normalizeRepo, Notice, readIssues } from './cnb.ts'

async function reply<T>(fn: () => Promise<T>): Promise<Reply<T>> {
  try {
    return { ok: true, value: await fn() }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Notice ? e.message : 'Orca 操作未完成。请检查插件授权和宿主状态。'
    }
  }
}
async function projects(orca: OrcaWorkerApi) {
  const result = await orca.host.call('project.list')
  return {
    truncated: result.truncated,
    projects: result.projects
      .filter((p) => p.kind === 'git')
      .map((p) => ({
        id: p.id,
        name: p.name,
        hostId: p.hostId ?? 'local',
        path: p.path
      }))
  }
}
async function digest(parts: string[]) {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(parts))
  )
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
export default function activate(orca: OrcaWorkerApi) {
  registerTasks(orca, reply, digest)
  const locks = new Set<string>()
  async function plan(target: Target): Promise<{ key: string; plan: Plan }> {
    const repo = normalizeRepo(target.repo)
    const url = issueURL(repo, target.number)
    if (repo !== (await orca.storage.get('repo'))) {
      throw new Notice('仓库已变更，请刷新 Issue 列表。')
    }
    const project: Project | undefined = (await projects(orca)).projects.find(
      (p) => p.id === target.projectId && p.hostId === target.hostId
    )
    if (!project) {
      throw new Notice('选择的 Git 项目已不可用，请重新选择。')
    }
    const key = `issue.${await digest([repo.toLowerCase(), target.number, project.hostId, project.id])}`
    const name = `cnb-${target.number}-${key.slice(6, 14)}`
    const record = await orca.storage.get(key)
    const id =
      record &&
      typeof record === 'object' &&
      'workspaceId' in record &&
      typeof record.workspaceId === 'string'
        ? record.workspaceId
        : ''
    return {
      key,
      plan: {
        project,
        name,
        url,
        status: id ? 'created' : record ? 'pending' : 'ready',
        workspaceId: id
      }
    }
  }
  orca.panels.handle('config', () =>
    reply(async () => {
      const repo = await orca.storage.get('repo')
      const protection = await orca.host.call('secrets.protection')
      const protectedStore = protection.status === 'os-keyring'
      return {
        repo: typeof repo === 'string' ? repo : '',
        nativeVersion: 2,
        protected: protectedStore,
        hasToken: protectedStore && !!(await orca.secrets.get('token'))
      }
    })
  )
  orca.panels.handle('configure', ({ repo }) =>
    reply(async () => {
      const normalized = normalizeRepo(repo)
      await orca.storage.set('repo', normalized)
      return normalized
    })
  )
  orca.panels.handle('issues', (input, { signal }) =>
    reply(async () => {
      const keyring = await orca.host.call('secrets.protection')
      const token = keyring.status === 'os-keyring' ? await orca.secrets.get('token') : null
      return readIssues(input.repo, input.filter, input.page, token, signal)
    })
  )
  orca.panels.handle('projects', () => reply(() => projects(orca)))
  orca.panels.handle('context', () =>
    reply(async () => {
      const current = await orca.host.call('workspace.readContext')
      if (!current?.workspaceId) {
        return null
      }
      const key = `work.${await digest([current.workspaceId])}`
      const context = await orca.storage.get(key)
      if (
        !context ||
        typeof context !== 'object' ||
        !('repo' in context) ||
        !('number' in context) ||
        typeof context.repo !== 'string' ||
        typeof context.number !== 'string'
      ) {
        return null
      }
      return {
        repo: context.repo,
        number: context.number,
        url: issueURL(context.repo, context.number)
      }
    })
  )
  async function linkWorkspace(
    target: Target,
    workspaceId: string,
    saveReceipt?: () => Promise<void>
  ) {
    const reverseKey = `work.${await digest([workspaceId])}`
    if (locks.has(reverseKey)) {
      throw new Notice('所选工作区正在关联，请稍后查看结果。')
    }
    locks.add(reverseKey)
    try {
      const context = await orca.storage.get(reverseKey)
      if (
        context &&
        (typeof context !== 'object' ||
          !('repo' in context) ||
          !('number' in context) ||
          context.repo !== target.repo ||
          context.number !== target.number)
      ) {
        throw new Notice('所选工作区已关联其他事项。')
      }
      await saveReceipt?.()
      if (!context) {
        await orca.storage.set(reverseKey, { repo: target.repo, number: target.number })
      }
    } finally {
      locks.delete(reverseKey)
    }
  }
  orca.panels.handle('preview', (target) =>
    reply(async () => {
      const { plan: preview } = await plan(target)
      if (preview.workspaceId) {
        await linkWorkspace(target, preview.workspaceId)
      }
      return preview
    })
  )
  async function recoveryChoices(target: Target) {
    const result = await orca.host.call('workspace.list')
    return {
      truncated: result.truncated,
      workspaces: result.workspaces
        .filter(
          (workspace) =>
            workspace.projectId === target.projectId &&
            (workspace.hostId ?? 'local') === target.hostId
        )
        .map((workspace) => ({ id: workspace.id, label: `${workspace.name} · ${workspace.path}` }))
    }
  }
  orca.panels.handle('recoveryChoices', (target) =>
    reply(async () => {
      if ((await plan(target)).plan.status !== 'pending') {
        throw new Notice('该事项没有待核对的创建。')
      }
      return recoveryChoices(target)
    })
  )
  orca.panels.handle('recover', (target) =>
    reply(async () => {
      const { key, plan: preview } = await plan(target)
      if (locks.has(key)) {
        throw new Notice('创建正在进行，请稍后查看结果。')
      }
      locks.add(key)
      try {
        const saved = (await plan(target)).plan
        if (saved.status !== 'pending' && saved.workspaceId !== target.workspaceId) {
          throw new Notice('创建状态已变更，请重新预览。')
        }
        const { workspaces } = await recoveryChoices(target)
        if (!workspaces.some(({ id }) => id === target.workspaceId)) {
          throw new Notice('所选工作区不在此 Git 项目和宿主中。')
        }
        await linkWorkspace(target, target.workspaceId, () =>
          orca.storage.set(key, {
            repo: target.repo,
            number: target.number,
            url: preview.url,
            name: preview.name,
            projectId: target.projectId,
            hostId: target.hostId,
            workspaceId: target.workspaceId
          })
        )
        return { ...preview, status: 'created' as const, workspaceId: target.workspaceId }
      } finally {
        locks.delete(key)
      }
    })
  )
  orca.panels.handle('create', (target) =>
    reply(async () => {
      const { key, plan: preview } = await plan(target)
      if (target.confirmedName !== preview.name) {
        throw new Notice('预览已变更，请重新确认。')
      }
      if (locks.has(key)) {
        throw new Notice('创建正在进行，请稍后查看结果。')
      }
      locks.add(key)
      try {
        // Re-read after acquiring the lock: another panel may have finished during project.list.
        if (await orca.storage.get(key)) {
          const saved = (await plan(target)).plan
          if (saved.workspaceId) {
            await linkWorkspace(target, saved.workspaceId)
          }
          return saved
        }
        const record = {
          repo: target.repo,
          number: target.number,
          url: preview.url,
          name: preview.name,
          projectId: target.projectId,
          hostId: target.hostId
        }
        await orca.storage.set(key, record)
        let workspaceId: string
        try {
          const created = await orca.host.call('workspace.create', {
            projectId: target.projectId,
            hostId: target.hostId,
            name: preview.name,
            setup: 'skip',
            open: false
          })
          workspaceId = created.workspaceId
          if (!workspaceId) {
            throw new Error('Unexpected CNB or workspace response')
          }
        } catch (e) {
          // Explicit host refusals precede creation. All other failures may follow the write.
          if (
            e &&
            typeof e === 'object' &&
            'code' in e &&
            ['capability_denied', 'not_permitted', 'invalid_params', 'unknown_method'].includes(
              String(e.code)
            )
          ) {
            await orca.storage.delete(key)
            throw new Notice('Orca 已拒绝创建。请检查工作区创建授权和所选项目。')
          }
          return { ...preview, status: 'pending' as const }
        }
        await linkWorkspace(target, workspaceId, () =>
          orca.storage.set(key, { ...record, workspaceId })
        )
        return { ...preview, status: 'created' as const, workspaceId }
      } finally {
        locks.delete(key)
      }
    })
  )
}
