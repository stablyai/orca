import * as z from 'zod'
import { createHash } from 'node:crypto'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AutomationCompletionReceipt } from '../../../shared/automations/history/automation-run-closeout'
import { canonicalAgentSessionDigest } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'

const Receipt = lazyZodSchema(() => {
  const text = z.string().trim().min(1).max(8_000)
  return z
    .strictObject({
      schemaVersion: z.literal(1),
      receiptId: text,
      jobKey: text,
      kind: z.enum(['completion', 'delivered']),
      outcome: z.enum(['success', 'no-work', 'failed']),
      completedAt: z.number().int().nonnegative(),
      summary: text,
      openWork: z.array(z.strictObject({ summary: text, owner: text })).max(100),
      sources: z.array(text).max(100),
      evidence: z
        .array(z.strictObject({ uri: text, messageId: text.optional() }))
        .min(1)
        .max(100),
      artifacts: z
        .array(
          z.strictObject({
            uri: text,
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
            size: z.number().int().nonnegative()
          })
        )
        .max(100),
      recovery: text
    })
    .refine(
      (receipt) =>
        receipt.kind !== 'delivered' || receipt.evidence.some((entry) => entry.messageId),
      { message: 'A delivery receipt requires a delivered message ID.' }
    )
})

/** Parse only business evidence; native identity is supplied separately by the host. */
export function parseAutomationCompletionReceipt(value: unknown): AutomationCompletionReceipt {
  return Receipt.parse(value)
}

export function automationCompletionReceiptHash(receipt: AutomationCompletionReceipt): string {
  return canonicalAgentSessionDigest(receipt)
}

/** Artifact bytes must be read at ingress; a path and a self-reported hash are not verification. */
export async function verifyAutomationReceiptArtifacts(
  receipt: AutomationCompletionReceipt,
  readArtifact: (uri: string) => Promise<Uint8Array>
): Promise<void> {
  for (const artifact of receipt.artifacts) {
    const bytes = await readArtifact(artifact.uri)
    if (
      bytes.byteLength !== artifact.size ||
      createHash('sha256').update(bytes).digest('hex') !== artifact.sha256
    ) {
      throw new Error('Automation receipt artifact does not match its stored bytes.')
    }
  }
}
