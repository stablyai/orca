import { expect, it } from 'vitest'
import { pickAgileFieldIds } from './jira-agile-fields'
import { mapJiraIssue } from './jira-issue-mapping'
import type { JiraRecord } from './jira-record-pages'

const site = {
  id: 's',
  siteUrl: 'https://jira.example.com',
  displayName: 'Jira',
  email: '',
  accountId: ''
}
const schema = { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float' }
const original = { id: 'original', name: 'Original Story Points', schema }
const current = { id: 'current', name: 'Story Points', schema }
const estimate = { ...current, name: 'Story point estimate' }
const native = { id: 'current', schema: { custom: 'com.pyxis.greenhopper.jira:jsw-story-points' } }

function points(catalog: JiraRecord[], fields: JiraRecord) {
  return mapJiraIssue(site, { fields }, undefined, pickAgileFieldIds(catalog)).storyPoints
}

it('never maps historical story points when the current estimate is cleared or missing', () => {
  for (const catalog of [
    [original, current],
    [current, original]
  ]) {
    expect(points(catalog, { original: 13, current: null })).toBeUndefined()
    expect(points(catalog, { original: 13 })).toBeUndefined()
  }
  expect(points([original], { original: 13 })).toBeUndefined()
})

it.each([
  [current, 5],
  [current, 0],
  [estimate, 0],
  [native, 3]
] as const)('maps %o to %i in either catalog order', (field, value) => {
  const fields = { original: 13, current: value }
  expect(points([original, field], fields)).toBe(value)
  expect(points([field, original], fields)).toBe(value)
})

it('keeps only unique current story point IDs', () => {
  expect(pickAgileFieldIds([original, current, current]).storyPoints).toEqual(['current'])
})
