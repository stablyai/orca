export function stageImports(directory: string) {
  const encoded = Buffer.from(directory).toString('base64')
  return `def _orca_stage_imports():
    import base64, importlib, importlib.machinery, os, sys
    directory = os.path.normpath(base64.b64decode('${encoded}').decode())
    previous = getattr(sys, '_orca_script_dir', None)
    def identity(spec):
        return (spec.origin, tuple(spec.submodule_search_locations or ())) if spec else None
    importlib.invalidate_caches()
    if previous and previous != directory:
        for name, module in list(sys.modules.items()):
            if '.' in name or module is None:
                continue
            loaded = getattr(module, '__spec__', None)
            prior = importlib.machinery.PathFinder.find_spec(name, [previous])
            if prior is None or identity(loaded) != identity(prior):
                continue
            next_stage = importlib.machinery.PathFinder.find_spec(name, [directory])
            if next_stage and identity(next_stage) != identity(loaded):
                for cached in list(sys.modules):
                    if cached == name or cached.startswith(name + '.'):
                        del sys.modules[cached]
    if previous in sys.path:
        sys.path.remove(previous)
    sys._orca_script_dir = directory
    sys.path.insert(0, directory)
_orca_stage_imports()
del _orca_stage_imports
`
}
