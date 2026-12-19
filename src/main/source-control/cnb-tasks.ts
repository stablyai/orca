import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { resolveCommandOnLocalPath } from '../ipc/command-path/command-path-resolver'
import { homedir } from 'node:os'
import { execFileCaptureToTermination } from '../git/command-runner/process-capture/exec-file-capture'
import { CNB_PAGE_SIZE, localCnbProject, type CnbTaskPage } from '../../shared/work-items/cnb-tasks'
import type { Store } from '../persistence/loading-store/store'

const query = lazyZodSchema(() =>
  z.object({
    repoId: z.string().min(1),
    project: z.string().min(1),
    kind: z.enum(['issues', 'pulls']),
    state: z.enum(['open', 'closed']),
    page: z.int().min(1).max(100000)
  })
)

const response = lazyZodSchema(() =>
  z.object({
    status: z.literal(200),
    header: z.object({ 'x-cnb-total': z.coerce.number().int().nonnegative() }),
    data: z
      .array(
        z.object({
          number: z.coerce.string().regex(/^\d+$/),
          title: z.string(),
          author: z.object({ nickname: z.string().nullish(), username: z.string() }).nullish()
        })
      )
      .max(CNB_PAGE_SIZE)
  })
)

export async function listCnbTasks(
  store: Pick<Store, 'getRepoForHost'>,
  input: unknown,
  signal: AbortSignal
): Promise<CnbTaskPage> {
  const params = query.safeParse(input)
  if (!params.success) {
    throw new Error('Invalid CNB task query')
  }
  const { repoId, kind, state, page } = params.data
  const registeredProject = (): string | null => {
    const repo = store.getRepoForHost(repoId, 'local')
    return repo ? localCnbProject(repo) : null
  }
  const project = registeredProject()
  if (!project || project !== params.data.project || signal.aborted) {
    throw new Error('Expected a local CNB repository')
  }
  try {
    const program =
      process.platform === 'win32' ? ((await resolveCommandOnLocalPath('cnb')) ?? 'cnb') : 'cnb'
    const { stdout } = await execFileCaptureToTermination(
      program,
      [
        kind,
        `list-${kind}`,
        '--repo',
        project,
        '--state',
        state,
        '--page',
        String(page),
        '--page-size',
        String(CNB_PAGE_SIZE),
        '--order-by=-updated_at',
        '--verbose'
      ],
      {
        cwd: homedir(),
        signal,
        canStart: () => !signal.aborted && registeredProject() === project,
        timeout: 15000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true
      }
    )
    if (signal.aborted || registeredProject() !== project) {
      throw new Error('CNB project changed')
    }
    const result = response.parse(JSON.parse(stdout.toString()))
    return {
      project,
      total: result.header['x-cnb-total'],
      items: result.data.map((item) => ({
        number: item.number,
        title: item.title,
        author: item.author?.nickname || item.author?.username || '',
        url: `https://cnb.cool/${project}/-/${kind}/${item.number}`
      }))
    }
  } catch {
    throw new Error('Unable to load CNB tasks')
  }
}
