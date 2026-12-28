import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { requireBotBudgetWorkerMail } from '../../../../bot-budget-worker-launch'
import { filterReadableGroupRecipients } from './send-delivery-admission'

type GroupAdmissionContext = Omit<Parameters<typeof filterReadableGroupRecipients>[0], 'mail'> & {
  runtime: OrcaRuntimeService
}

export async function filterAdmittedGroupRecipients<T extends { to: string; runId?: string }>(
  context: GroupAdmissionContext,
  recipients: readonly T[]
): Promise<T[]> {
  const readable = filterReadableGroupRecipients(
    { ...context, mail: context.runtime.parts.mail },
    recipients
  )
  for (const recipient of readable) {
    await requireBotBudgetWorkerMail(context.runtime, recipient.to, context.messageType ?? 'status')
  }
  return readable
}
