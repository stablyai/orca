// What the panel draws for a mod pane, once mod-pane-tree.ts has checked the agent's tree.

export type ModPanePress = { plugin: string; handle: number; key?: string }

/** Claude Code's theme keys, as the chat's own state colors. */
export type ModPaneTone = 'default' | 'accent' | 'faint' | 'success' | 'danger' | 'warning'

/** A tone of the chat's, or the mod's own CSS color. */
export type ModPaneColor = { tone: ModPaneTone } | { css: string }

export type ModPaneTextStyle = {
  color: ModPaneColor | null
  background: ModPaneColor | null
  weight: 'regular' | 'medium' | 'semibold' | 'bold' | null
  size: 'caption' | 'footnote' | 'body' | 'heading' | 'title' | null
  italic: boolean
  underline: boolean
  strikethrough: boolean
  mono: boolean
  tabular: boolean
  truncate: boolean
  maxLines: number | null
  /** The whole style while the pointer is over the nearest keyed box. */
  hover: ModPaneTextStyle | null
}

/** `id` is the element's place in the tree, which keeps its React identity across redraws. */
export type ModPaneInline = { id: string } & (
  | { kind: 'string'; text: string }
  | { kind: 'text'; style: ModPaneTextStyle; children: ModPaneInline[] }
  /** `href` is null when the address was not http(s): the text draws plain. */
  | { kind: 'link'; href: string | null; children: ModPaneInline[] }
)

export type ModPaneSpaceStep = 'xs' | 'sm' | 'md' | 'lg' | 'xl'
/** Cells (whole or part) or a step the panel sizes its own way. */
export type ModPaneSpace = { cells: number } | { step: ModPaneSpaceStep }
export type ModPaneLength = { cells: number } | { percent: number }

export type ModPaneBoxLayout = {
  direction: 'row' | 'column' | 'row-reverse' | 'column-reverse'
  wrap: 'nowrap' | 'wrap' | 'wrap-reverse' | null
  grow: number | null
  shrink: number | null
  alignItems: 'flex-start' | 'center' | 'flex-end' | 'stretch' | null
  alignSelf: 'flex-start' | 'center' | 'flex-end' | 'auto' | null
  justifyContent:
    | 'flex-start'
    | 'center'
    | 'flex-end'
    | 'space-between'
    | 'space-around'
    | 'space-evenly'
    | null
  gap: ModPaneSpace | null
  columnGap: ModPaneSpace | null
  rowGap: ModPaneSpace | null
  padding: ModPaneSides
  margin: ModPaneSides
  width: ModPaneLength | null
  height: ModPaneLength | null
  minWidth: ModPaneLength | null
  minHeight: ModPaneLength | null
  border: { dashed: boolean; color: ModPaneColor | null } | null
  surface: ModPaneColor | null
  /** Its colors while the pointer is over the nearest keyed box; null for those it keeps. */
  hover: { surface: ModPaneColor | null; border: ModPaneColor | null } | null
  /** Out of the flow at these cells from its parent's edges (`position: "absolute"`). */
  place: ModPanePlace | null
  clips: boolean
  scrollsX: boolean
  mono: boolean
}

export type ModPanePlace = Record<'top' | 'right' | 'bottom' | 'left', number | null>

export type ModPaneSides = {
  top: ModPaneSpace | null
  right: ModPaneSpace | null
  bottom: ModPaneSpace | null
  left: ModPaneSpace | null
}

export type ModPaneSelectOption = { value: string; label: string }

/** `id` is the element's place in the tree, or its `key` among its siblings. */
export type ModPaneNode = { id: string } & (
  | {
      kind: 'box'
      key: string | null
      layout: ModPaneBoxLayout
      /** Shown only while the pointer is over the nearest keyed box. */
      onHover: boolean
      children: ModPaneNode[]
    }
  | { kind: 'text'; key: string | null; style: ModPaneTextStyle; children: ModPaneInline[] }
  | {
      kind: 'button'
      key: string | null
      label: ModPaneInline[]
      variant: 'default' | 'primary' | 'secondary' | 'plain' | 'dismiss'
      dim: boolean
      hotkey: string | null
      /** A button drawn as a card; null when its label is words. */
      card: ModPaneNode[] | null
      press: ModPanePress | null
    }
  | { kind: 'markdown'; key: string | null; text: string; dim: boolean }
  | {
      kind: 'input'
      key: string
      label: string | null
      placeholder: string | null
      value: string
      submitLabel: string | null
      rows: number
      press: ModPanePress | null
    }
  | {
      kind: 'select'
      key: string
      label: string | null
      options: ModPaneSelectOption[]
      value: string | null
      press: ModPanePress | null
    }
  | {
      kind: 'progress'
      key: string | null
      label: string
      /** 0 to 1; null while the end is unknown. */
      fraction: number | null
      valueText: string | null
    }
  | { kind: 'code'; key: string | null; source: string }
  /** Where a chat site's mod put Orca's own drawing (its `await next(e)`). */
  | { kind: 'image'; key: string | null; src: string; alt: string; columns: number; rows: number }
  | { kind: 'engine' }
  /** A mini-app of the mod's own (`Client`), run apart and drawn in this region. */
  | {
      kind: 'client'
      key: string
      plugin: string
      module: string
      props: unknown
      width: ModPaneLength | null
      height: ModPaneLength | null
      grow: number | null
    }
  /** An element Orca can't draw, by its tag. */
  | { kind: 'unsupported'; element: string }
  | {
      kind: 'svg'
      key: string | null
      /** Always `data:image/svg+xml;base64,...`. */
      src: string
      /** The markup, for a picture that reacts to the pointer. */
      interactive: string | null
      alt: string
      width: number | null
      height: number | null
    }
)
