import type { CloudChatAgent } from '../../../../../shared/agent-launch/cloud/cloud-chat-agent'
import { cloudChatProvider } from '../../../../../shared/agent-launch/cloud/cloud-chat-agent'
import type { CloudWorker } from './cloud-worker'

/** How each cloud treats files a worker leaves changed. */
const LEFTOVER_CHANGES: Record<CloudChatAgent, string> = {
  'claude-cloud':
    'This environment pushes any changes you leave behind and opens a pull request by itself. So unless the task asks for changes, restore the working tree before you finish.',
  'codex-cloud':
    'Changes you make here are thrown away when you finish. If the task asks for changes, put the whole diff in your report.'
}

/** A cloud worker's task. It has no Orca commands: the host reads its report from its last message. */
export function buildCloudWorkerBrief(worker: CloudWorker, taskSpec: string): string {
  const { label } = cloudChatProvider(worker.agent)
  return `You are a worker in ${label}. Another agent gave you the task below and reads your report. Nobody watches while you work.

You have your own copy of this GitHub repository:
- Repository: ${worker.repo}
- Branch: ${worker.branch}
- Commit: ${worker.commit}

Before anything else, run \`git rev-parse HEAD\`. If it isn't that commit, fetch the branch and check the commit out. If you can't, change nothing and report failed.

Rules:
- Do the task yourself, in this one session. Don't start other agents or sessions, and don't schedule anything for later.
- Don't commit, push or open a pull request unless the task asks for it. ${LEFTOVER_CHANGES[worker.agent]}
- Never put secrets or tokens in your report.
- Don't use a question tool. If you can't go on without an answer, stop and ask in your report.

Every time you stop, end with one message whose first line is exactly one of these:
RESULT: done
RESULT: failed
RESULT: question
Write your report under that line. Only this message reaches the other agent, so include what it needs: what you found or changed, the commands you ran, and the numbers.

Task:
${taskSpec}`
}
