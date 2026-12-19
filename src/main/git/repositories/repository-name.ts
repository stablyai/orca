import { basename } from 'node:path'
export function getRepoName(path: string): string {
  const name = basename(path)
  return name.replace(/\.git$/i, '')
}
