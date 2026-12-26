import { createContext, useContext, type ReactNode } from "react";

const SpacingContext = createContext<{ zeroMargin: boolean }>({ zeroMargin: false });

export function SpacingProvider({
  value,
  children,
}: {
  value: { zeroMargin: boolean };
  children: ReactNode;
}) {
  return (
    <SpacingContext.Provider value={value}>
      {children}
    </SpacingContext.Provider>
  );
}

export function useSpacing(): { zeroMargin: boolean } {
  return useContext(SpacingContext);
}
