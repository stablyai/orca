import {
  Host,
  OutlinedTextField,
  Text as ComposeText,
  useNativeState,
} from "@expo/ui/jetpack-compose";
import { fillMaxWidth } from "@expo/ui/jetpack-compose/modifiers";
import { TextFieldApi } from "@a2ui/web_core/v0_9/basic_catalog";
import React, { useEffect } from "react";
import { useColorScheme } from "react-native";

import { createReactComponent } from "../../adapter";

export const TextField = createReactComponent(TextFieldApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const value = props.value !== undefined && props.value !== null ? String(props.value) : "";
  const nativeValue = useNativeState(value);

  useEffect(() => {
    if (nativeValue.value !== value) {
      nativeValue.value = value;
    }
  }, [nativeValue, value]);

  const hasError = !!props.validationErrors?.length;
  const validationMessage = props.validationErrors?.[0];
  const isLong = props.variant === "longText";
  const isPassword = props.variant === "obscured";
  const isNumber = props.variant === "number";

  const handleTextChange = (text: string) => {
    props.setValue(text);
  };

  return (
    <Host
      matchContents={{ vertical: true }}
      colorScheme={colorScheme === "dark" ? "dark" : "light"}
      style={{ width: "100%" }}
    >
      <OutlinedTextField
        value={nativeValue}
        onValueChange={handleTextChange}
        isError={hasError}
        singleLine={!isLong}
        minLines={isLong ? 4 : undefined}
        maxLines={isLong ? 4 : undefined}
        visualTransformation={isPassword ? "password" : "none"}
        keyboardOptions={{
          keyboardType: isPassword ? "password" : isNumber ? "number" : "text",
          imeAction: "done",
        }}
        modifiers={[fillMaxWidth()]}
      >
        {props.label ? (
          <OutlinedTextField.Label>
            <ComposeText>{props.label}</ComposeText>
          </OutlinedTextField.Label>
        ) : null}
        {validationMessage ? (
          <OutlinedTextField.SupportingText>
            <ComposeText>{validationMessage}</ComposeText>
          </OutlinedTextField.SupportingText>
        ) : null}
      </OutlinedTextField>
    </Host>
  );
});
