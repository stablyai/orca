import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_KNOWLEDGE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'knowledge', 'attach-file'],
    usage: 'orca bot knowledge attach-file --value <json> | --value-stdin',
    summary:
      'Stream an observed regular file from this calling agent’s trusted workspace into Knowledge.',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'value', 'value-stdin'],
    notes: [
      'Input: requestId, expectedVaultId, path, sha256, attribution, optional mediaType. Supply the observed file SHA-256; no root, bot or scope selector.',
      'Relative paths use the host-pinned launch directory, bounded by the trusted workspace. Symlinks, hardlinks, escapes and source changes are rejected.',
      'Remote workers read on their own host and upload chunks home. Nothing is finalized until the entire source is revalidated. Reuse identical input and requestId after uncertainty.'
    ]
  },
  {
    path: ['bot', 'knowledge', 'attach'],
    usage: 'orca bot knowledge attach --value <json> | --value-stdin',
    summary:
      'Retain an original source through durable, sequential upload chunks; does not create a page.',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'value', 'value-stdin'],
    notes: [
      'Input: requestId, expectedVaultId, filename, attribution, optional mediaType, offset, bytesBase64, final. Decoded chunks at most 48 KiB. Keep metadata and requestId unchanged throughout an upload and retries.',
      'Start at offset zero. Empty bytes are allowed only for a final chunk. Exact chunk replay is safe across host restarts; different bytes or gaps are rejected.',
      'Only a published final response returns evidence. Append that evidence through save-page or a claim. Download cited binary originals using query operation attachment with id, expectedHash, evidenceIndex, offset and maxBytes (at most 32 KiB).'
    ]
  },
  {
    path: ['bot', 'knowledge', 'pre-compact'],
    usage: 'orca bot knowledge pre-compact',
    summary: 'Internal synchronous provider preservation hook; reads its event from stdin.',
    allowedFlags: [...CLI_GLOBAL_FLAGS]
  },
  {
    path: ['bot', 'knowledge', 'mutate'],
    usage: 'orca bot knowledge mutate --value <json> | --value-stdin',
    summary:
      'Publish evidence-backed assertions or correct, withdraw, supersede and merge fenced knowledge.',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'value', 'value-stdin'],
    notes: [
      'JSON operations: create_claim, create_relationship, edit_body, recall, correct, withdraw, supersede, merge, annotate, extract_section. No bot, folder or scope selector.',
      'extract_section requires source:{id,expectedRevision,expectedHash}, sectionStart, destination:{title,type,aliases?} or a connected page fence, summary and reason. It moves the full heading section atomically, retaining links, evidence and claim subjects.',
      'Every request requires requestId, expectedVaultId, expectedOntologyFingerprint; existing records require id, expectedRevision and expectedHash (nested in source/destination for extraction).',
      'annotate requires reason and annotations (source_page, source_event, identity, attribution_confidence, continuity, record_class), entities, aliases:{add?,remove?}, or addEvidence. It preserves prose and lifecycle; historical records allow fixture classification only.',
      'recall requires private read-and-save authority: set:{summary,triggers?,importance?,projects?} or clear:true. Source and agent-inference claims cannot be approved.',
      'Undo supersede or merge with undo:true and undoOfRequestId naming the original publication, plus current target fences. Withdrawal has no undo.'
    ]
  },
  {
    path: ['bot', 'knowledge', 'recover'],
    usage: 'orca bot knowledge recover --value <json> | --value-stdin',
    summary:
      'Read scoped knowledge history and retained mutation bytes, or resume an accepted publication.',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'value', 'value-stdin'],
    notes: [
      'JSON operations: history, mutation, resume. Recovery is available even while a pending publication blocks normal reads.',
      'Mutation views: receipt, before, proposed, displaced. Before/proposed require recordId. Bytes are bounded base64 chunks; carry their observed hash when paging.',
      'Resume requires requestId and expectedVaultId; it never overwrites a conflict. Read-only audiences cannot resume writes.'
    ]
  },
  {
    path: ['bot', 'knowledge', 'remember'],
    usage: 'orca bot knowledge remember --value <json> | --value-stdin',
    summary: 'Remember durable decisions and preferences with a retained conversation excerpt.',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'value', 'value-stdin'],
    notes: [
      'Input: attribution, excerpt (at most 16 KiB), items (1–20 text/kind/origin entries), optional requestId.',
      'Origins: source or user_belief. Never agent_inference. No invented subjects or new entity pages.',
      'Save final outcomes, not progress. Exclude secrets; use words no broader than the retained excerpt.'
    ]
  },
  {
    path: ['bot', 'knowledge', 'query'],
    usage: 'orca bot knowledge query --value <json> | --value-stdin',
    summary: 'Consult the knowledge partition authorized for this bot session.',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'value', 'value-stdin'],
    notes: [
      'JSON operations: status, ontology, lookup, grep, records, record, evidence_read, connections, timeline, attachment. No bot, folder or scope selector.',
      'evidence_read requires id, expectedHash and evidenceIndex from an observed record. Pass nextOffset as offset to read another UTF-8 window (maxChars at most 3000).',
      'timeline supports list, day (date/week/timezone), last_seen (entity); filter exact kind/timeField/since/until/order, group:source with entity, eligibility:include_inactive for non-withdrawn history. Carry snapshot when paging.',
      'Run from a bot session. Authority comes from the host, never the JSON input.'
    ]
  },
  {
    path: ['bot', 'knowledge', 'save-page'],
    usage: 'orca bot knowledge save-page --value <json> | --value-stdin',
    summary: 'Create or update a knowledge page with revision, hash, vault and ontology fences.',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'value', 'value-stdin'],
    notes: [
      'Inspect status and the current record before writing. Preserve requestId when retrying an uncertain save.',
      'A host pre-compaction flush may omit requestId when it supplies a title; the host derives a stable scoped ID. Outside that turn requestId is required.',
      'Writes disabled by the owner and read-only grants are enforced by the host.'
    ]
  }
]
