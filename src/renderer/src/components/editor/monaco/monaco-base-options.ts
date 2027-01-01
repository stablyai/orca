/** For every editor that shows a user's text. */
export const MONACO_BASE_OPTIONS = {
  dropIntoEditor: { enabled: false },
  // Monaco asks about characters such as U+2028 in a box that stops the whole window, and its OK deletes them.
  unusualLineTerminators: 'off'
} as const
