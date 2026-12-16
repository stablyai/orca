import { describe, expect, it } from 'vitest'
import { readWorkflowJobs } from './check-workflow-jobs'

const job = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'failure' })

// A 150-job matrix run whose jobs share one name: 100 on page 1, the rest on page 2.
const matrixJobs = Array.from({ length: 150 }, (_, i) => job(i + 1, 'test'))
const firstPagePath = 'repos/o/r/actions/runs/9/jobs?per_page=100'

function fakeApi(runJobs: ReturnType<typeof job>[]): {
  fetchJson: (path: string) => Promise<unknown>
  paths: string[]
} {
  const paths: string[] = []
  const fetchJson = async (path: string): Promise<unknown> => {
    paths.push(path)
    if (path === firstPagePath) {
      return { total_count: runJobs.length, jobs: runJobs.slice(0, 100) }
    }
    const jobId = Number(/^repos\/o\/r\/actions\/jobs\/(\d+)$/.exec(path)?.[1])
    const found = runJobs.find((entry) => entry.id === jobId)
    if (!found) {
      throw new Error('HTTP 404: Not Found')
    }
    return found
  }
  return { fetchJson, paths }
}

describe('readWorkflowJobs', () => {
  it('reads the opened job directly when its id is past an incomplete page 1', async () => {
    const api = fakeApi(matrixJobs)
    const jobs = await readWorkflowJobs(api.fetchJson, 'repos/o/r', 9, {
      checkRunId: 120,
      checkName: 'test'
    })
    expect(jobs.map((entry) => entry.id)).toEqual([120])
    expect(api.paths).toEqual([firstPagePath, 'repos/o/r/actions/jobs/120'])
  })

  it('falls back to page-1 name matching when the direct job read 404s', async () => {
    const api = fakeApi([
      job(150, 'lint'),
      ...Array.from({ length: 149 }, (_, i) => job(i + 1, 'build'))
    ])
    const jobs = await readWorkflowJobs(api.fetchJson, 'repos/o/r', 9, {
      checkRunId: 500,
      checkName: 'lint'
    })
    expect(jobs.map((entry) => entry.id)).toEqual([150])
    expect(api.paths).toEqual([firstPagePath, 'repos/o/r/actions/jobs/500'])
  })

  it('matches the opened job by id on page 1 without another request', async () => {
    const api = fakeApi(matrixJobs)
    const jobs = await readWorkflowJobs(api.fetchJson, 'repos/o/r', 9, {
      checkRunId: 7,
      checkName: 'test'
    })
    expect(jobs.map((entry) => entry.id)).toEqual([7])
    expect(api.paths).toEqual([firstPagePath])
  })

  it('keeps page-1 name matching when a complete page 1 does not list the check run', async () => {
    const api = fakeApi([job(1, 'build'), job(2, 'lint')])
    const jobs = await readWorkflowJobs(api.fetchJson, 'repos/o/r', 9, {
      checkRunId: 500,
      checkName: 'lint'
    })
    expect(jobs.map((entry) => entry.id)).toEqual([2])
    expect(api.paths).toEqual([firstPagePath])
  })

  it('keeps page-1 name matching when only a name is known', async () => {
    const api = fakeApi(matrixJobs)
    const jobs = await readWorkflowJobs(api.fetchJson, 'repos/o/r', 9, { checkName: 'test' })
    expect(jobs).toHaveLength(100)
    expect(api.paths).toEqual([firstPagePath])
  })
})
