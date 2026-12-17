import { createContext } from 'react'

export type CommentMarkdownMermaidMode = boolean | 'closed'

export const CommentMarkdownMermaidContext = createContext<CommentMarkdownMermaidMode>(true)
export const CommentMarkdownMermaidSourceContext = createContext(false)
