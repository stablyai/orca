import { describe, expect, it } from 'vitest'
import { gitRepoRootFor } from './runtime-git-repo-path'

describe('gitRepoRootFor', () => {
  it('TC-009-1 正常：相对路径拼到工作区根下', () => {
    expect(gitRepoRootFor('/work/app', 'packages/cli')).toBe('/work/app/packages/cli')
  })

  it('TC-009-2 边界：缺省与空串都读工作区自身；根尾斜杠被归一', () => {
    expect(gitRepoRootFor('/work/app', undefined)).toBe('/work/app')
    expect(gitRepoRootFor('/work/app', '')).toBe('/work/app')
    expect(gitRepoRootFor('/work/app/', 'sub')).toBe('/work/app/sub')
  })

  it('TC-009-3 异常：绝对路径、上跳与反斜杠一律拒绝', () => {
    expect(() => gitRepoRootFor('/work/app', '/etc')).toThrow('invalid_repo_path')
    expect(() => gitRepoRootFor('/work/app', '../other')).toThrow('invalid_repo_path')
    expect(() => gitRepoRootFor('/work/app', 'a/../../b')).toThrow('invalid_repo_path')
    expect(() => gitRepoRootFor('/work/app', 'a\\b')).toThrow('invalid_repo_path')
  })

  it('TC-009-4 异常：同前缀的兄弟目录不算在区内', () => {
    expect(() => gitRepoRootFor('/work/app', '../app-2')).toThrow('invalid_repo_path')
  })
})
