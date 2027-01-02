import { defineMethod } from '../../../core'
import {
  GiteaPRChecks,
  GiteaPRDiff,
  GiteaPRDetails,
  GiteaPRFiles,
  GiteaListPRs,
  GiteaMergePR
} from '#shared/rpc-contract/source-control/gitea-params'

// The token never leaves this host: every method takes a repo selector and returns mapped data only.
export const GITEA_METHODS = [
  defineMethod({
    name: 'gitea.listPRs',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaListPRs,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.listGiteaRepoPRs(
        params.repo,
        params.state,
        params.page,
        params.perPage,
        params.query ?? null,
        params.wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'gitea.prDetails',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaPRDetails,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.getGiteaRepoPRDetails(
        params.repo,
        params.number,
        params.wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'gitea.prChecks',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaPRChecks,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.getGiteaRepoPRChecks(
        params.repo,
        params.number,
        params.headSha ?? null,
        params.wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'gitea.prFiles',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaPRFiles,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.getGiteaRepoPRFiles(
        params.repo,
        params.number,
        params.headSha ?? null,
        params.wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'gitea.prDiff',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaPRDiff,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.getGiteaRepoPRDiff(
        params.repo,
        {
          number: params.number,
          filePath: params.filePath ?? null,
          expand: params.expand === true,
          headSha: params.headSha ?? null
        },
        params.wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'gitea.mergePR',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaMergePR,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.mergeGiteaRepoPR(
        params.repo,
        params.number,
        params.method ?? null,
        params.expectedHeadSha ?? null,
        params.title ?? null,
        params.message ?? null
      )
  })
]
