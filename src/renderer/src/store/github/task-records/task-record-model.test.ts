import { describe, expect, it } from 'vitest'
import { PROJECT_ASSIGNEE_LIMIT, login, projectList } from './task-record-model'

describe('projectList on a capped Project row', () => {
  const project = (row: string[], full: string[]) =>
    projectList(row, full, PROJECT_ASSIGNEE_LIMIT, login)

  it('refills only the slots freed by removed members', () => {
    const row = ['alice', 'bob', 'carol', 'dave', 'eve']
    expect(project(row, ['bob', 'carol', 'dave', 'eve', 'frank'])).toEqual([
      'bob',
      'carol',
      'dave',
      'eve',
      'frank'
    ])
    expect(project(row, ['bob', 'carol', 'dave', 'eve', 'frank', 'grace'])).toEqual([
      'bob',
      'carol',
      'dave',
      'eve',
      'frank'
    ])
  })

  it('never drops kept members from a row already over the limit', () => {
    const row = ['alice', 'bob', 'carol', 'dave', 'eve', 'frank']
    expect(project(row, [...row, 'grace'])).toEqual(row)
  })
})
