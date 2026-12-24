import { adfChildren, adfRecord, adfString } from './adf-nodes'

type ListItemRenderer = (item: unknown, prefix: string) => string

/** Renders an ADF taskList as GFM task items, reusing the bullet list-item layout. */
export function renderTaskList(list: unknown, renderListItem: ListItemRenderer): string {
  return adfChildren(adfRecord(list).content)
    .map((child) => {
      const item = adfRecord(child)
      if (item.type === 'taskList') {
        // ADF nests a task list as a sibling after the item it belongs to.
        return renderListItem({ content: [item] }, '  ')
      }
      // Why: taskItem holds inline nodes directly, unlike listItem's paragraphs.
      const body =
        item.type === 'taskItem'
          ? { content: [{ type: 'paragraph', content: item.content }] }
          : item
      const rendered = renderListItem(body, '- ').slice(1)
      // Why: GFM shows a task marker with no text as literal "[ ]", not a checkbox.
      if (!rendered.trim()) {
        return ''
      }
      const checkbox = adfString(adfRecord(item.attrs).state) === 'DONE' ? '[x]' : '[ ]'
      // Why: "*" keeps an adjacent "-" bullet list from merging into one loose list.
      return `* ${checkbox}${rendered}`
    })
    .filter(Boolean)
    .join('\n')
}
