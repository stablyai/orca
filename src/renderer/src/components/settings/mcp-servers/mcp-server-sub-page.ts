/**
 * Settings › MCP servers › one server's page, on the host it was opened for (its environment id, null
 * for this computer); `title` fills in once the server is read. `enterKey`: opened from the list's
 * Enter key action, so the page goes straight to Headers once its details load.
 */
export type McpServerSubPage = {
  id: string
  title: string
  host: string | null
  enterKey?: true
}
