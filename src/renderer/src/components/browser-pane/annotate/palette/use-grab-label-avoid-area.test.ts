// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { parseGrabLabelAvoidArea } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { cleanup } from '@testing-library/react'

describe('validating a footprint from the renderer', () => {
  it('accepts finite numbers and null', () => {
    const area = { x: 1, y: 2, width: 3, height: 4, frameWidth: 5, frameHeight: 6 }
    expect(parseGrabLabelAvoidArea(area)).toEqual(area)
    expect(parseGrabLabelAvoidArea(null)).toBeNull()
  })

  it('rejects anything that could reach the page as more than a number', () => {
    const valid = { x: 1, y: 2, width: 3, height: 4, frameWidth: 5, frameHeight: 6 }
    expect(parseGrabLabelAvoidArea(undefined)).toBeUndefined()
    expect(parseGrabLabelAvoidArea('x')).toBeUndefined()
    expect(parseGrabLabelAvoidArea({ ...valid, x: '1;alert(1)' })).toBeUndefined()
    expect(parseGrabLabelAvoidArea({ ...valid, width: Number.NaN })).toBeUndefined()
    expect(parseGrabLabelAvoidArea({ ...valid, y: Infinity })).toBeUndefined()
    expect(parseGrabLabelAvoidArea({ ...valid, frameWidth: 0 })).toBeUndefined()
    expect(parseGrabLabelAvoidArea({ ...valid, height: -1 })).toBeUndefined()
    expect(parseGrabLabelAvoidArea({ ...valid, x: 1e9 })).toBeUndefined()
  })
})

afterEach(cleanup)
