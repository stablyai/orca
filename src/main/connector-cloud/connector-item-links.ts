// Every agent text a connector request carries, as it leaves this machine: the one place an agent's
// `[words](item:<n>)` (bot-item-references.ts) is decided, whichever command or outbox sent it.
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { CONNECTOR_CLOUD_ITEM_LINKS_FEATURE } from '../../shared/connector-cloud-features'
import { CONNECTOR_ACTIONS_PATH } from '../../shared/connector-action-contract'
import { CONNECTOR_PATHS } from '../../shared/connectors/connector-cloud-paths'
import {
  mayHoldItemLinks,
  rewriteItemLinks,
  type ItemLinkTreeNode
} from '../../shared/bots/bot-item-references'

const commonMark = unified().use(remarkParse)

/** What the decision reads: the cloud's last hello answer, and this computer's item numbers (null
 *  when they can't be read). */
export type ConnectorItemLinkFacts = {
  cloudFeatures: ReadonlySet<string> | null
  known: () => Promise<((number: number) => boolean) | null>
}

type Known = ((number: number) => boolean) | null

/**
 * A link stays for a cloud that signs it, and only to an item this computer has; any other is its
 * words. Numbers that can't be read leave the text as it is, never stripped of links it may have.
 */
async function sent(text: string, facts: ConnectorItemLinkFacts, known: () => Promise<Known>) {
  if (!mayHoldItemLinks(text)) {
    return text
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remark's mdast Root is a tree of nodes with type, url, position and children, the shape ItemLinkTreeNode reads.
  const root = commonMark.parse(text) as unknown as ItemLinkTreeNode
  if (!facts.cloudFeatures?.has(CONNECTOR_CLOUD_ITEM_LINKS_FEATURE)) {
    return rewriteItemLinks(text, root, () => ({ words: true }))
  }
  const has = await known()
  return has
    ? rewriteItemLinks(text, root, (number) => (has(number) ? { keep: true } : { words: true }))
    : text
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
