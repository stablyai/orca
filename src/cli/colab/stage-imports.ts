export function stageImports(directory: string) {
  const encoded = Buffer.from(directory).toString('base64')
  return `def _orca_stage_imports():
    import base64, importlib, importlib.machinery, os, sys
    directory = os.path.normpath(base64.b64decode('${encoded}').decode())
    previous = getattr(sys, '_orca_script_dir', None)
    def identity(spec):
        return (spec.origin, tuple(spec.submodule_search_locations or ())) if spec else None
    def namespace(spec):
        return spec is not None and spec.origin is None and spec.submodule_search_locations is not None
    def discard(name):
        for cached in list(sys.modules):
            if cached == name or cached.startswith(name + '.'):
                module = sys.modules.pop(cached)
                parent, _, child = cached.rpartition('.')
                owner = sys.modules.get(parent)
                if owner is not None and getattr(owner, child, None) is module:
                    delattr(owner, child)
    importlib.invalidate_caches()
    candidates = []
    if previous and previous != directory:
        for name, module in list(sys.modules.items()):
            if '.' in name or module is None:
                continue
            loaded = getattr(module, '__spec__', None)
            prior = importlib.machinery.PathFinder.find_spec(name, [previous])
            owned_namespace = namespace(loaded) and namespace(prior) and bool(
                set(prior.submodule_search_locations) & set(loaded.submodule_search_locations))
            if prior is None or (identity(loaded) != identity(prior) and not owned_namespace):
                continue
            if importlib.machinery.PathFinder.find_spec(name, [directory]):
                candidates.append((name, loaded, identity(loaded)))
    if previous in sys.path:
        sys.path.remove(previous)
    sys._orca_script_dir = directory
    sys.path.insert(0, directory)
    importlib.invalidate_caches()
    for name, loaded, original in candidates:
        following = importlib.machinery.PathFinder.find_spec(name, sys.path)
        if following is None:
            continue
        if namespace(loaded) and namespace(following):
            prospective = {name: following}
            descendants = sorted((key for key in sys.modules if key.startswith(name + '.')),
                                 key=lambda key: key.count('.'))
            for cached in descendants:
                module = sys.modules.get(cached)
                parent = prospective.get(cached.rpartition('.')[0])
                if module is None or parent is None or parent.submodule_search_locations is None:
                    continue
                replacement = importlib.machinery.PathFinder.find_spec(cached, parent.submodule_search_locations)
                prospective[cached] = replacement
                current = getattr(module, '__spec__', None)
                if replacement and not (namespace(current) and namespace(replacement)):
                    if identity(current) != identity(replacement):
                        discard(cached)
        elif original != identity(following):
            discard(name)
_orca_stage_imports()
del _orca_stage_imports
`
}
