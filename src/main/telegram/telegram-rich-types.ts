// Official Telegram Bot API (10.1-10.5) Rich Message wire models.

export type TelegramRichTextBold = { type: 'bold'; text: TelegramRichText }
export type TelegramRichTextItalic = { type: 'italic'; text: TelegramRichText }
export type TelegramRichTextUnderline = { type: 'underline'; text: TelegramRichText }
export type TelegramRichTextStrikethrough = { type: 'strikethrough'; text: TelegramRichText }
export type TelegramRichTextSpoiler = { type: 'spoiler'; text: TelegramRichText }
export type TelegramRichTextCode = { type: 'code'; text: TelegramRichText }
export type TelegramRichTextUrl = { type: 'url'; text: TelegramRichText; url: string }
export type TelegramRichTextEmailAddress = {
  type: 'email_address'
  text: TelegramRichText
  email_address: string
}

export type TelegramRichText =
  | string
  | TelegramRichText[]
  | TelegramRichTextBold
  | TelegramRichTextItalic
  | TelegramRichTextUnderline
  | TelegramRichTextStrikethrough
  | TelegramRichTextSpoiler
  | TelegramRichTextCode
  | TelegramRichTextUrl
  | TelegramRichTextEmailAddress

export type TelegramRichTableAlign = 'left' | 'center' | 'right'
export type TelegramRichTableValign = 'top' | 'middle' | 'bottom'

export type TelegramRichBlockTableCell = {
  text?: TelegramRichText
  is_header?: true
  colspan?: number
  rowspan?: number
  align: TelegramRichTableAlign
  valign: TelegramRichTableValign
}

export type TelegramRichListItemType = 'a' | 'A' | 'i' | 'I' | '1'

export type TelegramInputRichBlockListItem = {
  blocks: TelegramInputRichBlock[]
  has_checkbox?: true
  is_checked?: true
  value?: number
  type?: TelegramRichListItemType
}

export type TelegramInputRichBlockParagraph = {
  type: 'paragraph'
  text: TelegramRichText
}

export type TelegramInputRichBlockSectionHeading = {
  type: 'heading'
  text: TelegramRichText
  size: 1 | 2 | 3 | 4 | 5 | 6
}

export type TelegramInputRichBlockPreformatted = {
  type: 'pre'
  text: TelegramRichText
  language?: string
}

export type TelegramInputRichBlockFooter = {
  type: 'footer'
  text: TelegramRichText
}

export type TelegramInputRichBlockDivider = {
  type: 'divider'
}

export type TelegramInputRichBlockList = {
  type: 'list'
  items: TelegramInputRichBlockListItem[]
}

export type TelegramInputRichBlockBlockQuotation = {
  type: 'blockquote'
  blocks: TelegramInputRichBlock[]
  credit?: TelegramRichText
}

// Bot API 10.3 added InputRichBlockExpandableBlockQuotation; Bot API 10.5 replaced `text` with `blocks`.
export type TelegramInputRichBlockExpandableBlockQuotation = {
  type: 'expandable_blockquote'
  blocks: TelegramInputRichBlock[]
  credit?: TelegramRichText
}

export type TelegramInputRichBlockTable = {
  type: 'table'
  cells: TelegramRichBlockTableCell[][]
  is_bordered?: true
  is_striped?: true
  is_compact?: true
  caption?: TelegramRichText
}

export type TelegramInputRichBlockDetails = {
  type: 'details'
  summary: TelegramRichText
  blocks: TelegramInputRichBlock[]
  is_open?: true
}

export type TelegramInputRichBlock =
  | TelegramInputRichBlockParagraph
  | TelegramInputRichBlockSectionHeading
  | TelegramInputRichBlockPreformatted
  | TelegramInputRichBlockFooter
  | TelegramInputRichBlockDivider
  | TelegramInputRichBlockList
  | TelegramInputRichBlockBlockQuotation
  | TelegramInputRichBlockExpandableBlockQuotation
  | TelegramInputRichBlockTable
  | TelegramInputRichBlockDetails

export type TelegramInputRichMessage =
  | { blocks: TelegramInputRichBlock[]; is_rtl?: boolean; skip_entity_detection?: boolean }
  | { html: string; is_rtl?: boolean; skip_entity_detection?: boolean }
  | { markdown: string; is_rtl?: boolean; skip_entity_detection?: boolean }

export type TelegramRichMessage = {
  blocks: unknown[]
  is_rtl?: boolean
}
