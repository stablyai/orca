#!/usr/bin/env node
import { NotImplementedError } from '../contracts'

console.error(new NotImplementedError('mcp entry point').message)
process.exitCode = 1
