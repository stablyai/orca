import type { AddProjectWay } from './AddProjectChoices'
import type { CloneTarget } from './project-admission-operations'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'

export type AddProjectPage = 'choose' | AddProjectWay | 'cloneInto' | 'createIn'

export type CloneRequest = {
  host: ProjectAdmissionHost
  target: CloneTarget
  name: string
  displayPath: string
}

export type CloneJob =
  | { status: 'idle' }
  | { status: 'cloning'; name: string; startedAt: number; hostKey: string }
  /** `retry` repeats the same clone on the same computer; the host cleaned up the failed attempt. */
  | { status: 'failed'; error: string; retry: CloneRequest }
  /** The reply never came (connection lost, or the wait ran out): the computer may still be cloning. */
  | { status: 'lost'; name: string; hostKey: string; operationId?: string }

/** A folder picked for one computer; it means nothing on another. */
export type HostPath = { hostKey: string; path: string }
