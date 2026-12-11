// One repo and environment of GET /v1/cloud-bots/repo-options, as New bot → Orca Cloud picks them.
import type * as z from 'zod'
import type { ListRepoOptionsResponse } from '../../../../shared/cloud-bots/cloud-bots-board-wire'

export type RepoOption = z.infer<typeof ListRepoOptionsResponse>['repos'][number]
export type RepoOptionEnvironment = RepoOption['environments'][number]
