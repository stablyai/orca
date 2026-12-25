import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { botErrorText } from './bot-presentation'

type ReceiptResult = {
  state: 'stored' | 'missing_in_group' | 'not_found'
  deliveredInGroup: boolean
  canRedeliver: boolean
  messageId?: string
}

async function runVerifyDelivery(args: {
  verifying: boolean
  groupId: string
  operationId: string
  setVerifying: (v: boolean) => void
  setCanRedeliver: (v: boolean) => void
  setReceiptInfo: (v: string) => void
  storedText: string
  pendingText: string
}) {
  if (args.verifying) {
    return
  }
  args.setVerifying(true)
  args.setCanRedeliver(false)
  try {
    const report = await callBotRpc<ReceiptResult>(
      { hostId: 'local' },
      'bots.groups.workspace.verifyReceipt',
      { groupId: args.groupId, operationId: args.operationId }
    )
    if (report.state === 'stored' && report.deliveredInGroup) {
      args.setReceiptInfo(args.storedText)
    } else {
      args.setCanRedeliver(Boolean(report.canRedeliver))
      args.setReceiptInfo(args.pendingText)
    }
  } catch (error) {
    args.setReceiptInfo(botErrorText(error))
  } finally {
    args.setVerifying(false)
  }
}

async function runRedeliverReceipt(args: {
  redelivering: boolean
  groupId: string
  operationId: string
  setRedelivering: (v: boolean) => void
  setCanRedeliver: (v: boolean) => void
  setReceiptInfo: (v: string) => void
  storedText: string
  pendingText: string
}) {
  if (args.redelivering) {
    return
  }
  args.setRedelivering(true)
  try {
    const report = await callBotRpc<ReceiptResult>(
      { hostId: 'local' },
      'bots.groups.workspace.redeliverReceipt',
      { groupId: args.groupId, operationId: args.operationId }
    )
    args.setCanRedeliver(false)
    args.setReceiptInfo(report.state === 'stored' ? args.storedText : args.pendingText)
  } catch (error) {
    args.setReceiptInfo(botErrorText(error))
  } finally {
    args.setRedelivering(false)
  }
}

export function WorkspaceTurnStatus({
  groupId,
  messageId,
  operationId,
  name,
  label,
  actual,
  actualVerified,
  executionPending,
  pending,
  onLocateOriginal
}: {
  groupId: string
  threadId?: string
  messageId: string
  operationId: string
  name: string
  label?: string
  actual?: string
  actualVerified?: boolean
  executionPending?: boolean
  pending?: boolean
  onLocateOriginal?: (targetMessageId: string) => Promise<boolean> | boolean | void
}) {
  const t = useTranslate()
  const [receiptInfo, setReceiptInfo] = useState('')
  const [canRedeliver, setCanRedeliver] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [redelivering, setRedelivering] = useState(false)
  if (!label && !actual && actualVerified === undefined && !pending && !executionPending) {
    return null
  }
  const storedText = t('bots.groups.workspace.receiptStored', 'Original group delivery confirmed.')
  const pendingText = t(
    'bots.groups.workspace.receiptUnconfirmed',
    'Original group receipt is still pending verification.'
  )
  async function locateOriginal() {
    const found = await onLocateOriginal?.(messageId)
    if (found === false) {
      setReceiptInfo(
        t('bots.groups.workspace.locateNotFound', 'Original post could not be located in history.')
      )
    }
  }
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      {label ? (
        <p>
          {name} · {t('bots.groups.workspace.plan', 'Planned workspace: {{name}}', { name: label })}
        </p>
      ) : null}
      {actualVerified !== undefined || actual ? (
        <p>
          {name} ·{' '}
          {actualVerified && actual
            ? t('bots.groups.workspace.actual', 'Actual execution directory: {{name}}', {
                name: actual
              })
            : t('bots.groups.workspace.actualUnverified', 'Actual execution directory: Unverified')}
        </p>
      ) : null}
      {executionPending && !pending ? (
        <p>
          {name} ·{' '}
          {t(
            'bots.groups.workspace.executionPending',
            'Execution outcome needs verification. Do not redo yet.'
          )}
        </p>
      ) : null}
      {pending ? (
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {t(
              'bots.groups.workspace.pending',
              'Work completed. Delivery to the original group needs verification.'
            )}
          </span>
          <button
            type="button"
            disabled={verifying}
            onClick={() =>
              void runVerifyDelivery({
                verifying,
                groupId,
                operationId,
                setVerifying,
                setCanRedeliver,
                setReceiptInfo,
                storedText,
                pendingText
              })
            }
          >
            {t('bots.groups.workspace.verifyDelivery', 'Verify original group delivery')}
          </button>
          {canRedeliver ? (
            <button
              type="button"
              disabled={redelivering}
              onClick={() =>
                void runRedeliverReceipt({
                  redelivering,
                  groupId,
                  operationId,
                  setRedelivering,
                  setCanRedeliver,
                  setReceiptInfo,
                  storedText,
                  pendingText
                })
              }
            >
              {t('bots.groups.workspace.redeliverReceipt', 'Re-verify permissions & redeliver')}
            </button>
          ) : null}
          <button type="button" onClick={() => void locateOriginal()}>
            {t('bots.groups.workspace.locateOriginal', 'Locate original post')}
          </button>
          {receiptInfo ? <span role="status">{receiptInfo}</span> : null}
        </div>
      ) : null}
    </div>
  )
}
