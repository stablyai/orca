export type GitHubRestResponse = {
  status: number
  etag?: string
  mediaType?: string
  body: string
}

/** Splits `gh api --include` output; null when the HTTP headers are missing. */
export function parseGitHubRestResponse(stdout: string): GitHubRestResponse | null {
  const separator = /\r?\n\r?\n/.exec(stdout)
  const status = /^HTTP\/\d+(?:\.\d+)? (\d{3})(?:[^\r\n]*)\r?\n/.exec(stdout)
  if (!separator || !status) {
    return null
  }
  const headers = stdout.slice(0, separator.index)
  return {
    status: Number(status[1]),
    etag: /^etag:[ \t]*([^\r\n]+)/im.exec(headers)?.[1].trim(),
    mediaType: /^content-type:[ \t]*([^\s;]+)/im.exec(headers)?.[1].toLowerCase(),
    body: stdout.slice(separator.index + separator[0].length)
  }
}
