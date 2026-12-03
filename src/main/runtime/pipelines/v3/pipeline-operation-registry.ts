import { createHash } from 'node:crypto'
import {
  OperationManifest,
  type OperationDataCodec,
  type OperationPin
} from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type { RegisteredOperation } from './pipeline-operation-contract'
import type { PipelineTargetSelector } from '../../../../shared/pipelines/v3/pipeline-v3-target'

export function operationSha256(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export class PipelineOperationRegistry {
  private readonly entries = new Map<string, RegisteredOperation>()

  constructor(
    private readonly codec: OperationDataCodec,
    operations: readonly RegisteredOperation[]
  ) {
    for (const operation of operations) {
      const { manifest } = operation
      const { body } = OperationManifest.parse(manifest)
      if (operationSha256(this.codec.encode(body)) !== manifest.digest) {
        throw new Error('operation_manifest_digest_mismatch')
      }
      this.codec.validateSchema(body.input.schema)
      this.codec.validateSchema(body.result.schema)
      const key = this.key(body)
      if (
        this.entries.has(key) ||
        new Set(body.requiredPostconditions).size !== body.requiredPostconditions.length ||
        (body.replay.requiresTargetIdempotency && !operation.adapter.targetIdempotency)
      ) {
        throw new Error('operation_manifest_conflict')
      }
      this.entries.set(key, {
        ...operation,
        manifest: structuredClone({ body, digest: manifest.digest })
      })
    }
  }

  resolve(pin: OperationPin): RegisteredOperation {
    const entry = this.entries.get(this.key(pin))
    if (!entry || entry.manifest.digest !== pin.digest) {
      throw new Error('operation_pin_unsupported')
    }
    return { ...entry, manifest: structuredClone(entry.manifest) }
  }

  snapshot() {
    return [...this.entries.values()].map(({ manifest }) => structuredClone(manifest))
  }

  stageManifest(pin: OperationPin, selector: PipelineTargetSelector): OperationManifest {
    const { manifest } = this.resolve(pin)
    if (
      selector.namespace !== manifest.body.intent.namespace ||
      selector.selector !== 'runWorkspace'
    ) {
      throw new Error('operation_stage_target_mismatch')
    }
    return manifest
  }

  private key(pin: Pick<OperationPin, 'id' | 'revision'>): string {
    return JSON.stringify([pin.id, pin.revision])
  }
}
