// Every agent text a connector request carries, as it leaves this machine: the one place an agent's
// `[words](item:<n>)` is decided, whichever command or outbox sent it.
import { CONNECTOR_ACTIONS_PATH } from '#shared/connector-action-contract'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-paths'
import {
  ITEM_LINKS_FEATURE,
  mayHoldItemLinks,
  rewriteItemLinks,
  type ItemLinkTreeNode
} from '../../../cloud/packages/connector-contract/src/item-links'
import { withoutBotWorkSettingsLinks } from '#shared/bots/settings/bot-work-intro'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'

type MarkdownParser = { parse: (text: string) => unknown }

const getCommonMark = memoizeSuccessfulLoad((): Promise<MarkdownParser> =>
  Promise.all([import('unified'), import('remark-parse')]).then(
    ([{ unified }, { default: remarkParse }]) => unified().use(remarkParse)
  )
)

/** What the decision reads: the cloud's last hello answer, and this computer's item numbers (null
 *  when they can't be read, which links none). */
export type ConnectorItemLinkFacts = {
  cloudFeatures: ReadonlySet<string> | null
  known: () => Promise<((number: number) => boolean) | null>
}

type Known = ((number: number) => boolean) | null

/**
 * A link stays for a cloud that signs it, and only to an item this computer has; any other is its
 * words. Numbers that can't be read link nothing: the cloud signs whatever link arrives.
 */
async function sent(written: string, facts: ConnectorItemLinkFacts, known: () => Promise<Known>) {
  const text = withoutBotWorkSettingsLinks(written)
  if (!mayHoldItemLinks(text)) {
    return text
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remark's mdast Root is a tree of nodes with type, url, position and children, the shape ItemLinkTreeNode reads.
  const root = (await getCommonMark()).parse(text) as unknown as ItemLinkTreeNode
  if (!facts.cloudFeatures?.has(ITEM_LINKS_FEATURE)) {
    return rewriteItemLinks(text, root, () => ({ words: true }))
  }
  const has = await known()
  return rewriteItemLinks(text, root, (number) =>
    has?.(number) ? { keep: true } : { words: true }
  )
}

type Body = Record<string, unknown>
const isBody = (value: unknown): value is Body => typeof value === 'object' && value !== null

async function withText<T>(value: T, key: string, said: (text: string) => Promise<string>) {
  if (!isBody(value) || typeof value[key] !== 'string') {
    return value
  }
  const text = await said(value[key])
  return text === value[key] ? value : { ...value, [key]: text }
}

async function eachIn(list: unknown, each: (entry: unknown) => Promise<unknown>) {
  if (!Array.isArray(list)) {
    return list
  }
  const out = await Promise.all(list.map(each))
  return out.every((entry, index) => entry === list[index]) ? list : out
}

/** `body` as `path` sends it, its agent texts decided; the same object when none changed. */
export async function connectorOutboundBody(
  path: string,
  body: unknown,
  facts: ConnectorItemLinkFacts
): Promise<unknown> {
  // Read once per request, and only when a text holds a link.
  let reading: Promise<Known> | null = null
  const said = (text: string) => sent(text, facts, () => (reading ??= facts.known()))
  if (!isBody(body)) {
    return body
  }
  if (path === CONNECTOR_PATHS.replies) {
    const texted = await withText(body, 'text', said)
    const { review } = body
    if (!isBody(review)) {
      return texted
    }
    const comments = await eachIn(review.comments, (note) => withText(note, 'body', said))
    return comments === review.comments ? texted : { ...texted, review: { ...review, comments } }
  }
  if (path === CONNECTOR_PATHS.events) {
    const events = await eachIn(body.events, async (event) =>
      isBody(event) && event.kind === 'reply'
        ? await withText(event, 'prose', said)
        : isBody(event) && event.kind === 'turn-ended'
          ? await withText(event, 'lastAssistantMessage', said)
          : event
    )
    return events === body.events ? body : { ...body, events }
  }
  if (path === CONNECTOR_ACTIONS_PATH) {
    const args = await withText(body.args, 'text', said)
    return args === body.args ? body : { ...body, args }
  }
  if (path.startsWith(`${CONNECTOR_PATHS.bots}/`) && /\/(?:posts|linear\/comments)$/.test(path)) {
    return await withText(body, 'text', said)
  }
  return body
}
