// `questions.*`: an agent session adds, changes, removes and lists its own entries, as the
// session the host verified. Each kind is one row below; its states and wording are its shared spec.
import type { ZodType } from 'zod'
import {
  QuestionsAdd,
  QuestionsList,
  QuestionsRemove,
  QuestionsUpdate
} from '../../../../../shared/rpc-contract/owner-inbox-params'
import {
  OWNER_INBOX_KIND_SPECS,
  type OwnerInboxEntry,
  type OwnerInboxKind
} from '../../../../../shared/owner-inbox/owner-inbox-entry'
import type { OwnerInboxWords } from '../../../orchestration/db/owner-inbox/owner-inbox-entry-store'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../core'
import { askerOf } from './owner-inbox-asker'

type AgentKind<Add, Update, Remove> = {
  kind: OwnerInboxKind
  params: {
    add: ZodType<Add>
    update: ZodType<Update>
    remove: ZodType<Remove>
    list: ZodType<{ all?: boolean }>
  }
  /** What the kind's params name besides the title. */
  words: (params: Add | Update) => Omit<OwnerInboxWords, 'title'>
  removeNote?: (params: Remove) => string | undefined
}

/** Tells readers of the entry's workspace the inbox changed; returns the entry. */
export function changed<E extends OwnerInboxEntry>(context: RpcContext, entry: E): E {
  context.runtime.notifyOwnerInboxChanged({ worktreeId: entry.worktreeId })
  return entry
}

function agentMethods<
  Add extends { title: string },
  Update extends { id: string; title?: string },
  Remove extends { id: string }
>(spec: AgentKind<Add, Update, Remove>) {
  const { kind } = spec
  const { plural } = OWNER_INBOX_KIND_SPECS[kind]
  const db = (context: RpcContext) => context.runtime.getOrchestrationDb()
  return [
    defineMethod({
      name: `${plural}.add`,
      ...notShared('workspace'),
      params: spec.params.add,
      handler: async (params: Add, context: RpcContext) => {
        const asker = await askerOf(context)
        const { body, replies } = spec.words(params)
        const entry = db(context).addOwnerInboxEntry({
          kind,
          asker,
          title: params.title,
          body: body ?? '',
          ...(replies ? { replies } : {})
        })
        return { [kind]: changed(context, entry) }
      }
    }),
    defineMethod({
      name: `${plural}.update`,
      ...notShared('workspace'),
      params: spec.params.update,
      handler: async (params: Update, context: RpcContext) => {
        const asker = await askerOf(context)
        const change = { title: params.title, ...spec.words(params) }
        // An update that names nothing is a mistake, not a quiet no-op.
        if (Object.values(change).every((value) => value === undefined)) {
          throw new InvalidArgumentError(
            'Name what to change: the title, the text, or the options.'
          )
        }
        const entry = db(context).updateOwnerInboxEntry(kind, params.id, asker, change)
        return { [kind]: changed(context, entry) }
      }
    }),
    defineMethod({
      name: `${plural}.remove`,
      ...notShared('workspace'),
      params: spec.params.remove,
      handler: async (params: Remove, context: RpcContext) => {
        const asker = await askerOf(context)
        const entry = db(context).removeOwnerInboxEntry(
          kind,
          params.id,
          asker,
          spec.removeNote?.(params)
        )
        return { [kind]: changed(context, entry) }
      }
    }),
    defineMethod({
      name: `${plural}.list`,
      ...notShared('workspace'),
      params: spec.params.list,
      handler: async (params: { all?: boolean }, context: RpcContext) => ({
        [plural]: db(context).listOwnerInboxEntriesForAsker(kind, await askerOf(context), {
          all: params.all === true
        })
      })
    })
  ]
}

export const OWNER_INBOX_AGENT_METHODS = [
  agentMethods({
    kind: 'question',
    params: {
      add: QuestionsAdd,
      update: QuestionsUpdate,
      remove: QuestionsRemove,
      list: QuestionsList
    },
    words: ({ context, ask }) => ({ body: context, replies: ask }),
    removeNote: ({ note }) => note
  })
].flat()
