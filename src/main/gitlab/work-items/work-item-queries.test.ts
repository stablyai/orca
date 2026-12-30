import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const glabMock = vi.hoisted(() => vi.fn())
vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: glabMock
}))

import { _resetKnownHostsCache } from '../projects/gitlab-known-host-probe'
import { getWorkItemDetails } from './work-item-details'
import { getWorkItemByProjectRef } from './work-item-queries'

describe('GitLab work items', () => {
  beforeEach(() => {
    _resetKnownHostsCache()
    glabMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    _resetKnownHostsCache()
  })

  function readForkMR(headPipeline: { id: number; project_id?: number }) {
    glabMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'auth') {
        return { stdout: 'git.corp.example\n  ✓ Logged in to git.corp.example as alice (keyring)' }
      }
      if (
        !args.includes('--hostname') ||
        args[args.indexOf('--hostname') + 1] !== 'git.corp.example'
      ) {
        throw new Error('Unknown GitLab host')
      }
      const reply = (body: unknown) => ({ stdout: JSON.stringify(body), stderr: '' })
      switch (args.at(-1)?.split('?')[0] ?? '') {
        case 'projects/team%2Fapp/merge_requests/42':
          return reply({
            iid: 42,
            title: 'Fork change',
            state: 'opened',
            source_project_id: 17,
            target_project_id: 23,
            head_pipeline: { ...headPipeline, status: 'failed' }
          })
        case 'projects/17/pipelines/71/jobs':
          return reply([{ id: 91, name: 'build', status: 'failed' }])
        case 'projects/17/pipelines/71/bridges':
          return reply([{ name: 'test', downstream_pipeline: { id: 73 } }])
        case 'projects/17/pipelines/73/jobs':
          return reply([{ id: 93, name: 'test', status: 'failed' }])
        case 'projects/team%2Fapp/pipelines/72/jobs':
          return reply([{ id: 92, name: 'build', status: 'failed' }])
        case 'projects/team%2Fapp/merge_requests/42/discussions':
        case 'projects/team%2Fapp/pipelines/72/bridges':
          return reply([])
        default:
          throw new Error('HTTP 404 Not Found')
      }
    })
    return getWorkItemDetails(
      '/repo',
      42,
      'mr',
      undefined,
      null,
      { host: 'git.corp.example', path: 'team/app', subfolder: 'gitlab' },
      {},
      { includeReviewDetails: false }
    )
  }

  it('loads fork MR jobs and their child jobs from the source pipeline project', async () => {
    const details = await readForkMR({ id: 71, project_id: 17 })
    expect(details?.item.projectRef?.path).toBe('team/app')
    const owner = { host: 'git.corp.example', path: '17', subfolder: 'gitlab' }
    expect(details?.pipelineJobs).toMatchObject([
      { id: 91, pipelineId: 71, projectRef: owner },
      { id: 93, pipelineId: 73, projectRef: owner }
    ])
  })

  it.each([{ id: 72, project_id: 23 }, { id: 72 }])(
    'keeps fork MR jobs on the target for pipeline %j',
    async (pipeline) => {
      const details = await readForkMR(pipeline)
      expect(details?.pipelineJobs).toMatchObject([{ id: 92, pipelineId: 72 }])
      expect(details?.pipelineJobs?.[0]).not.toHaveProperty('projectRef')
    }
  )

  it('strips a configured instance subfolder only when stripSubfolder is enabled', async () => {
    const apiPaths: string[] = []
    glabMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return {
          stdout: [
            'git.corp.example',
            '  ✓ Logged in to git.corp.example as alice (keyring)',
            '  ✓ REST API Endpoint: https://git.corp.example/gitlab/api/v4/'
          ].join('\n'),
          stderr: ''
        }
      }
      if (args[0] === 'api') {
        apiPaths.push(args.at(-1) ?? '')
        return {
          stdout: JSON.stringify({
            id: 9,
            iid: 42,
            title: 'Fix subfolder lookup',
            state: 'opened',
            web_url: 'https://git.corp.example/gitlab/team/app/-/issues/42'
          }),
          stderr: ''
        }
      }
      return { stdout: '', stderr: '' }
    })

    const pasted = await getWorkItemByProjectRef(
      '/repo',
      { host: 'git.corp.example', path: 'gitlab/team/app' },
      42,
      'issue',
      null,
      {},
      { stripSubfolder: true }
    )
    expect(apiPaths).toEqual(['projects/team%2Fapp/issues/42'])
    expect(pasted?.projectRef).toEqual({
      host: 'git.corp.example',
      path: 'team/app',
      subfolder: 'gitlab'
    })

    // Already-resolved project paths (e.g. a real group named `gitlab`) must not be stripped again.
    apiPaths.length = 0
    await getWorkItemByProjectRef(
      '/repo',
      { host: 'git.corp.example', path: 'gitlab/team/app' },
      42,
      'issue'
    )
    expect(apiPaths).toEqual(['projects/gitlab%2Fteam%2Fapp/issues/42'])
  })

  it('keeps parent host and subfolder when loading child pipeline jobs from web_url', async () => {
    const hostCalls: string[] = []
    const reply = (body: unknown) => ({ stdout: JSON.stringify(body), stderr: '' })

    glabMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'auth') {
        return {
          stdout: [
            'plain.example',
            '  ✓ Logged in to plain.example as alice (keyring)',
            '  ✓ REST API Endpoint: http://plain.example:8080/tools/gitlab/api/v4/'
          ].join('\n'),
          stderr: ''
        }
      }
      const hostIndex = args.indexOf('--hostname')
      const host = hostIndex >= 0 ? args[hostIndex + 1] : ''
      hostCalls.push(host)
      if (host !== 'plain.example') {
        throw new Error(`Unexpected GitLab host: ${host}`)
      }
      switch (args.at(-1)?.split('?')[0] ?? '') {
        case 'projects/team%2Fapp/merge_requests/42':
          return reply({
            iid: 42,
            title: 'Ported subfolder MR',
            state: 'opened',
            head_pipeline: { id: 71, status: 'failed' }
          })
        case 'projects/team%2Fapp/pipelines/71/jobs':
          return reply([{ id: 91, name: 'build', status: 'failed' }])
        case 'projects/team%2Fapp/pipelines/71/bridges':
          return reply([
            {
              name: 'test',
              downstream_pipeline: {
                id: 73,
                web_url: 'http://plain.example:8080/tools/gitlab/team/child/-/pipelines/73'
              }
            }
          ])
        case 'projects/team%2Fchild/pipelines/73/jobs':
          return reply([{ id: 93, name: 'test', status: 'failed' }])
        case 'projects/team%2Fapp/merge_requests/42/discussions':
          return reply([])
        default:
          throw new Error(`HTTP 404 Not Found: ${args.at(-1)}`)
      }
    })

    const ported = await getWorkItemDetails(
      '/repo',
      42,
      'mr',
      undefined,
      null,
      { host: 'plain.example', path: 'team/app', subfolder: 'tools/gitlab' },
      {},
      { includeReviewDetails: false }
    )
    expect(ported?.pipelineJobs).toMatchObject([
      { id: 91, pipelineId: 71 },
      {
        id: 93,
        pipelineId: 73,
        projectRef: { host: 'plain.example', path: 'team/child', subfolder: 'tools/gitlab' }
      }
    ])
    expect(hostCalls.every((host) => host === 'plain.example')).toBe(true)

    _resetKnownHostsCache()
    hostCalls.length = 0
    glabMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'auth') {
        return {
          stdout: 'git.corp.example\n  ✓ Logged in to git.corp.example as alice (keyring)',
          stderr: ''
        }
      }
      const hostIndex = args.indexOf('--hostname')
      const host = hostIndex >= 0 ? args[hostIndex + 1] : ''
      hostCalls.push(host)
      if (host !== 'git.corp.example') {
        throw new Error(`Unexpected GitLab host: ${host}`)
      }
      switch (args.at(-1)?.split('?')[0] ?? '') {
        case 'projects/team%2Fapp/merge_requests/42':
          return reply({
            iid: 42,
            title: 'Subfolder fallback MR',
            state: 'opened',
            head_pipeline: { id: 72, status: 'failed' }
          })
        case 'projects/team%2Fapp/pipelines/72/jobs':
          return reply([{ id: 92, name: 'build', status: 'failed' }])
        case 'projects/team%2Fapp/pipelines/72/bridges':
          return reply([
            {
              name: 'verify',
              downstream_pipeline: {
                id: 74,
                web_url: 'https://git.corp.example/gitlab/team/child/-/pipelines/74'
              }
            }
          ])
        case 'projects/team%2Fchild/pipelines/74/jobs':
          return reply([{ id: 94, name: 'verify', status: 'failed' }])
        case 'projects/team%2Fapp/merge_requests/42/discussions':
          return reply([])
        default:
          throw new Error(`HTTP 404 Not Found: ${args.at(-1)}`)
      }
    })

    const fallback = await getWorkItemDetails(
      '/repo',
      42,
      'mr',
      undefined,
      null,
      { host: 'git.corp.example', path: 'team/app', subfolder: 'gitlab' },
      {},
      { includeReviewDetails: false }
    )
    expect(fallback?.pipelineJobs).toMatchObject([
      { id: 92, pipelineId: 72 },
      {
        id: 94,
        pipelineId: 74,
        projectRef: { host: 'git.corp.example', path: 'team/child', subfolder: 'gitlab' }
      }
    ])
    expect(hostCalls.every((host) => host === 'git.corp.example')).toBe(true)
  })
})
