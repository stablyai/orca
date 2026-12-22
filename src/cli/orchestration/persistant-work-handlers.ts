import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'

type Work = {
  id: string
  project: string | null
  title: string
  objective: string
  acceptance: string
  authority: string
  state: string
  ownerDispatchId: string | null
  revision: number
}

function workText(work: Work): string {
  return `${work.id} [${work.state}] ${work.title} (revision ${work.revision})`
}

export const ORCHESTRATION_PERSISTANT_WORK_HANDLERS: Record<string, CommandHandler> = {
  'orchestration work-create': async ({ flags, client, json }) => {
    const result = await client.call<{ work: Work }>('orchestration.persistant.workCreate', {
      project: getPresentStringFlag(flags, 'project'),
      title: getRequiredStringFlag(flags, 'title'),
      objective: getPresentStringFlag(flags, 'objective'),
      acceptance: getPresentStringFlag(flags, 'acceptance'),
      authority: getPresentStringFlag(flags, 'authority'),
      // An agent registers the chat it runs in unless told otherwise.
      sessionId:
        getPresentStringFlag(flags, 'session-id') ??
        (process.env.ORCA_AGENT_SESSION_ID || undefined)
    })
    printResult(result, json, (value) => workText(value.work))
  },
  'orchestration work-get': async ({ flags, client, json }) => {
    const result = await client.call<{ work: Work | null }>('orchestration.persistant.workGet', {
      workId: getPresentStringFlag(flags, 'work-id'),
      // An agent registers the chat it runs in unless told otherwise.
      sessionId:
        getPresentStringFlag(flags, 'session-id') ??
        (process.env.ORCA_AGENT_SESSION_ID || undefined)
    })
    printResult(result, json, (value) => (value.work ? workText(value.work) : 'Work not found.'))
  },
  'orchestration work-list': async ({ flags, client, json }) => {
    const result = await client.call<{ works: Work[] }>('orchestration.persistant.workList', {
      project: getPresentStringFlag(flags, 'project')
    })
    printResult(result, json, (value) =>
      value.works.length === 0 ? 'No Persistant works found.' : value.works.map(workText).join('\n')
    )
  },
  'orchestration work-update': async ({ flags, client, json }) => {
    const result = await client.call<{ work: Work }>('orchestration.persistant.workUpdate', {
      workId: getRequiredStringFlag(flags, 'work-id'),
      expectedRevision: Number(getRequiredStringFlag(flags, 'revision')),
      ...(flags.has('project') ? { project: getPresentStringFlag(flags, 'project') } : {}),
      ...(flags.has('title') ? { title: getPresentStringFlag(flags, 'title') } : {}),
      ...(flags.has('objective') ? { objective: getPresentStringFlag(flags, 'objective') } : {}),
      ...(flags.has('acceptance') ? { acceptance: getPresentStringFlag(flags, 'acceptance') } : {}),
      ...(flags.has('authority') ? { authority: getPresentStringFlag(flags, 'authority') } : {}),
      ...(flags.has('state') ? { state: getRequiredStringFlag(flags, 'state') } : {})
    })
    printResult(result, json, (value) => workText(value.work))
  }
}
