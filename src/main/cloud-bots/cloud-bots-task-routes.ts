// The run task routes of the C1 table (cloud-bots-routes.ts): retry, publish, merge, takeover,
// inspection and workspace access.
import {
  HandbackRequest,
  HandbackResponse,
  PublishTaskRequest,
  PublishTaskResponse,
  RetryTaskRequest,
  RetryTaskResponse,
  TakeoverRequest,
  TakeoverResponse
} from '../../shared/cloud-bots/cloud-bots-run-wire'
import {
  InspectBlobResponse,
  InspectTreeResponse,
  ReviewDiffResponse,
  WorkspaceAccessRequest,
  WorkspaceAccessResponse
} from '../../shared/cloud-bots/cloud-bots-inspect-wire'
import {
  CancelMergeRequest,
  CancelMergeResponse,
  MergeTaskRequest,
  MergeTaskResponse,
  ReverifyMergeRequest,
  ReverifyMergeResponse
} from '../../shared/cloud-bots/cloud-bots-merge-wire'
import { WorkspaceId } from '../../shared/cloud-bots/cloud-bots-wire-primitives'
import { inspect, run, seg, task, type Route } from './cloud-bots-route-paths'

type TaskOp =
  | 'retryTask'
  | 'publishTask'
  | 'mergeTask'
  | 'reverifyMerge'
  | 'cancelMerge'
  | 'takeover'
  | 'handback'
  | 'inspectTree'
  | 'inspectBlob'
  | 'reviewDiff'
  | 'workspaceAccess'

export const TASK_ROUTES: { [K in TaskOp]: Route<K> } = {
  retryTask: {
    method: 'POST',
    path: (p) => `${task(p)}/retry`,
    body: RetryTaskRequest,
    response: RetryTaskResponse
  },
  publishTask: {
    method: 'POST',
    path: (p) => `${task(p)}/publish`,
    body: PublishTaskRequest,
    response: PublishTaskResponse
  },
  mergeTask: {
    method: 'POST',
    path: (p) => `${task(p)}/merge`,
    body: MergeTaskRequest,
    response: MergeTaskResponse
  },
  reverifyMerge: {
    method: 'POST',
    path: (p) => `${task(p)}/merge/reverify`,
    body: ReverifyMergeRequest,
    response: ReverifyMergeResponse
  },
  cancelMerge: {
    method: 'POST',
    path: (p) => `${task(p)}/merge/cancel`,
    body: CancelMergeRequest,
    response: CancelMergeResponse
  },
  takeover: {
    method: 'POST',
    path: (p) => `${task(p)}/takeover`,
    body: TakeoverRequest,
    response: TakeoverResponse
  },
  handback: {
    method: 'POST',
    path: (p) => `${task(p)}/handback`,
    body: HandbackRequest,
    response: HandbackResponse
  },
  inspectTree: {
    method: 'GET',
    path: (p) => `${task(p)}/inspect/tree${inspect(p)}`,
    response: InspectTreeResponse
  },
  inspectBlob: {
    method: 'GET',
    path: (p) => `${task(p)}/inspect/blob${inspect(p)}`,
    response: InspectBlobResponse
  },
  reviewDiff: {
    method: 'GET',
    path: (p) => `${task(p)}/review-diff`,
    response: ReviewDiffResponse
  },
  workspaceAccess: {
    method: 'POST',
    path: (p) => `${run(p)}/workspaces/${seg(WorkspaceId, p.workspaceId)}/access`,
    body: WorkspaceAccessRequest,
    response: WorkspaceAccessResponse
  }
}
