import type { KeyObject } from 'node:crypto'
import { createHwRunAdmission, type HwRunReceipt } from './hw-run-admission'
import type { HwRunJournalAccess } from './hw-run-storage-protocol'
import { readHwRunJob } from './hw-run-job-reader'
import { createHwRunSocket } from './hw-run-socket'
import type { OrcaRuntimeService } from '../orca-runtime'
import { cancelHwRunJob } from './hw-run-job-stop'
import { createHwRunJobMail } from './hw-run-job-mail'
import { listenOnInheritedHwRunSocket } from './hw-run-inherited-listener'

type AdmissionOptions = Parameters<typeof createHwRunAdmission>[0]
type RuntimePolicy = Omit<AdmissionOptions, 'ownedJob'>
type Request = Parameters<Parameters<typeof createHwRunSocket>[0]['execute']>[0]
type Submit = Extract<Request, { op: 'submit' }>

function launchReply(receipt: HwRunReceipt) {
  return { run_id: receipt.runId, task_id: receipt.taskId, dispatch_id: receipt.dispatchId }
}

export function createHwRunRuntimeSocket(options: {
  publicKey: KeyObject
  policy: RuntimePolicy
  journal: HwRunJournalAccess
  runtime: OrcaRuntimeService
  launch: (
    request: Submit,
    nativeRepoId: string,
    checkAdmission: () => Promise<void>
  ) => Promise<HwRunReceipt>
}) {
  const { journal, policy } = options
  const admission = createHwRunAdmission({
    ...policy,
    ownedJob: journal.ownedJob
  })
  const mail = createHwRunJobMail(options.runtime)
  function requireDb() {
    const db = options.runtime.getExistingOrchestrationDb()
    if (!db) {
      throw new Error('HW-run orchestration database unavailable.')
    }
    return db
  }

  return createHwRunSocket({
    publicKey: options.publicKey,
    admission,
    async execute(request, nativeRepoId) {
      if (request.op === 'submit') {
        const checkAdmission = async () => {
          if ((await admission.start(request.actor, request.projectRef)) !== nativeRepoId) {
            throw new Error('HW-run launch admission changed.')
          }
        }
        await checkAdmission()
        const claim = await journal.claim(request)
        if (claim.state === 'bound') {
          await checkAdmission()
          return launchReply(claim.receipt)
        }
        if (claim.state === 'outcome_unknown') {
          throw new Error('HW-run launch outcome is unknown.')
        }
        const receipt = await options.launch(request, nativeRepoId, checkAdmission)
        const recipientKey = mail.capture(requireDb(), receipt)
        await journal.bind(request, receipt, recipientKey)
        await checkAdmission()
        return launchReply(receipt)
      }
      if (request.op === 'status' || request.op === 'result') {
        return readHwRunJob(requireDb(), request.op, request.receipt)
      }
      if (request.op === 'cancel') {
        return cancelHwRunJob(options.runtime, request.receipt)
      }
      if (request.op === 'send') {
        return mail.send(requireDb(), request, journal, async () => {
          const fresh = await admission.job(request.actor, 'send', request.jobId, request.receipt)
          if (fresh?.nativeRepoId !== nativeRepoId) {
            throw new Error('HW-run send admission changed.')
          }
        })
      }
      throw new Error('Unsupported HW-run operation.')
    }
  })
}

export async function startInheritedHwRunRuntimeSocket(
  options: Parameters<typeof createHwRunRuntimeSocket>[0],
  listener: { fd: number; path: string }
) {
  const server = createHwRunRuntimeSocket(options)
  await listenOnInheritedHwRunSocket(server, listener.fd, listener.path)
  return server
}
